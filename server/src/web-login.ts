// 설치 코드 등록과, 켜 두었으면 그 앞의 OIDC 로그인. 로그인 세션은 등록까지만 가는 자격이고 휴대폰 API 는 받지 않는다.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  deviceIdOf,
  isSigningPublicKey,
  PhoneRegistration,
  PROTOCOL_VERSION,
  type EnrollOptions,
} from '@passknock/protocol';
import type { DeviceAuth } from './auth.ts';
import type { Clock } from './clock.ts';
import type { OidcConfig } from './config.ts';
import { parseJson, readBody, send } from './http.ts';
import { hasLiveInstallCode, redeemInstallCode, wrongCodeWindow, type Redemption } from './install-code.ts';
import { OidcLogin, type LoginAttempt } from './oidc.ts';

export const LOGIN_TTL_MS = 10 * 60_000;

/** 로그인하지 않은 호출이 메모리를 채우지 못하게 */
const MAX_ENTRIES = 1_000;

const REDEMPTION_STATUS: Record<Redemption, number> = { registered: 204, refused: 403, blocked: 429, conflict: 409 };

/** 쿠키 값으로 찾는 메모리 보관. 시간이 지나거나 넘치면 버린다. */
class Expiring<T> {
  readonly #entries = new Map<string, { value: T; until: number }>();
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  add(value: T): string {
    if (this.#entries.size >= MAX_ENTRIES) this.#entries.delete(this.#entries.keys().next().value!);
    const id = randomBytes(32).toString('base64url');
    this.#entries.set(id, { value, until: this.#clock.now() + LOGIN_TTL_MS });
    return id;
  }

  get(id: string): T | undefined {
    const entry = this.#entries.get(id);
    if (entry && this.#clock.now() >= entry.until) this.#entries.delete(id);
    return this.#entries.get(id)?.value;
  }

  delete(id: string): void {
    this.#entries.delete(id);
  }
}

/** https 면 `__Host-` 로 다른 하위 도메인이 덮어쓰지 못하게 한다. */
function cookie(name: string, secure: boolean) {
  const full = secure ? `__Host-passknock-${name}` : `passknock-${name}`;
  const attributes = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  return {
    read: (req: IncomingMessage): string =>
      (req.headers.cookie ?? '')
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${full}=`))
        ?.slice(full.length + 1) ?? '',
    set: (value: string) => `${full}=${value}; Max-Age=${LOGIN_TTL_MS / 1000}; ${attributes}`,
    clear: () => `${full}=; Max-Age=0; ${attributes}`,
  };
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { location, 'cache-control': 'no-store' }).end();
}

/** 오류 글에는 토큰이나 사용자 정보가 섞일 수 있어 부호만 남긴다. */
function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  // 제공자에 닿지 못하면 까닭 부호(ENOTFOUND 등)가 cause 에 있다.
  const code = [error, error.cause]
    .map((value) => (value instanceof Error && 'code' in value ? value.code : undefined))
    .find((value) => typeof value === 'string');
  return code ?? error.name;
}

export function webLogin(
  { db, clock, audience }: DeviceAuth,
  config: OidcConfig | undefined,
  log: (line: string) => void,
  closing: AbortSignal,
  phoneAdded: () => void,
) {
  const oidc = config && new OidcLogin(config, `${audience}/auth/callback`, closing);
  /** OIDC 가 없으면 로그인 대신 틀린 답의 속도를 제한한다. */
  const countWrong = oidc ? undefined : wrongCodeWindow();
  const attempts = new Expiring<LoginAttempt>(clock);
  const sessions = new Expiring<true>(clock);
  const secure = audience.startsWith('https:');
  const attemptCookie = cookie('login', secure);
  const sessionCookie = cookie('session', secure);

  async function login(oidc: OidcLogin, res: ServerResponse): Promise<void> {
    const { attempt, url } = await oidc.begin();
    res.setHeader('set-cookie', attemptCookie.set(attempts.add(attempt)));
    redirect(res, url.href);
  }

  async function callback(oidc: OidcLogin, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const attemptId = attemptCookie.read(req);
    const attempt = attempts.get(attemptId);
    attempts.delete(attemptId);
    if (!attempt) return redirect(res, '/?login=failed');
    res.setHeader('set-cookie', attemptCookie.clear());
    if (!(await oidc.finish(url.search, attempt))) {
      log('login denied');
      return redirect(res, '/?login=denied');
    }
    res.setHeader('set-cookie', [attemptCookie.clear(), sessionCookie.set(sessions.add(true))]);
    redirect(res, '/');
  }

  async function registerPhone(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 브라우저는 POST 에 Origin 을 붙인다. 다른 출처의 페이지가 세션 쿠키로 부르지 못한다.
    if (req.headers.origin !== audience) return send(res, 403);
    const sessionId = sessionCookie.read(req);
    if (oidc && !sessions.get(sessionId)) return send(res, 401);
    const body = await readBody(req);
    if (body === undefined) return send(res, 413);
    const registration = PhoneRegistration.safeParse(parseJson(body));
    if (!registration.success) return send(res, 400);
    const { code, publicKey } = registration.data;
    if (!(await isSigningPublicKey(publicKey))) return send(res, 400);

    const id = await deviceIdOf(publicKey);
    const redemption = redeemInstallCode(db, code, { id, publicKey }, clock.now(), countWrong);
    if (redemption === 'registered') {
      if (oidc) {
        sessions.delete(sessionId);
        res.setHeader('set-cookie', sessionCookie.clear());
      }
      // 설치 코드로 등록한 휴대폰은 지금 주소에 묶인다.
      db.putPublicAddress(audience);
      log(`phone registered ${id}`);
      phoneAdded();
    }
    send(res, REDEMPTION_STATUS[redemption]);
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const route = `${req.method} ${url.pathname}`;
    if (route === 'POST /auth/phone') return registerPhone(req, res);
    if (route === 'GET /auth/options') {
      const options: EnrollOptions = {
        v: PROTOCOL_VERSION,
        oidc: oidc !== undefined,
        installCode: hasLiveInstallCode(db, oidc !== undefined),
      };
      return send(res, 200, options);
    }
    if (!oidc) return send(res, 404);
    if (route === 'GET /auth/session') return send(res, sessions.get(sessionCookie.read(req)) ? 204 : 401);
    if (route !== 'GET /auth/login' && route !== 'GET /auth/callback') return send(res, 404);
    try {
      await (route === 'GET /auth/login' ? login(oidc, res) : callback(oidc, req, res, url));
    } catch (error) {
      log(`login failed ${errorCode(error)}`);
      redirect(res, '/?login=failed');
    }
  };
}
