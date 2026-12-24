// 겹친 compose 구성에서 Tailscale 컨테이너의 LocalAPI 를 읽어 공개 주소를 알아낸다. 서버의 다른 곳은 주소만 받는다.
import { request, type IncomingMessage } from 'node:http';
import type { Clock } from './clock.ts';

export const STATUS_POLL_MS = 2_000;
const CALL_TIMEOUT_MS = 10_000;
/** LocalAPI 는 다른 `Host` 를 거절한다. */
const LOCAL_API_HOST = 'local-tailscaled.sock';
const ADMIN = 'https://login.tailscale.com/admin';

export interface TailscaleAddress {
  url: string;
  /** 기기 키가 만료되는 때. 만료를 끄면 없다. */
  keyExpiry?: string;
}

/** `/localapi/v0/status` 에서 읽는 것 */
interface Status {
  BackendState?: string;
  AuthURL?: string;
  Self?: { DNSName?: string; CapMap?: Record<string, unknown>; KeyExpiry?: string };
}

export interface TailscaleOptions {
  socketPath: string;
  clock: Clock;
  log: (line: string) => void;
  signal: AbortSignal;
}

async function call(socketPath: string, method: string, path: string, signal: AbortSignal): Promise<unknown> {
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const options = { socketPath, method, path, signal, headers: { host: LOCAL_API_HOST }, timeout: CALL_TIMEOUT_MS };
    const req = request(options, resolve);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
  const body = (await res.setEncoding('utf8').toArray()).join('');
  if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
  return JSON.parse(body);
}

/** HTTPS 와 Funnel 을 한 번에 켜는 주소. `tailscale funnel` 명령이 쓰는 길이고, 못 받으면 관리 콘솔을 알린다. */
async function enableLinks({ socketPath, signal }: TailscaleOptions, https: boolean, funnel: boolean): Promise<string> {
  const answer = (await call(socketPath, 'POST', '/localapi/v0/query-feature?feature=funnel', signal).catch(
    () => undefined,
  )) as { URL?: string } | undefined;
  const missing = [https ? '' : 'HTTPS certificates', funnel ? '' : 'Funnel'].filter(Boolean).join(' and ');
  const links = answer?.URL
    ? [answer.URL]
    : [https ? '' : `${ADMIN}/dns (HTTPS Certificates)`, funnel ? '' : `${ADMIN}/acls ("funnel" node attribute)`];
  return `Waiting for Tailscale: turn on ${missing} at ${links.filter(Boolean).join(' and ')}`;
}

/** 주소를 줄 수 있으면 그 주소, 아니면 기다리는 까닭을 담은 로그 한 줄 */
async function check(options: TailscaleOptions): Promise<TailscaleAddress | string> {
  let status: Status;
  try {
    status = (await call(options.socketPath, 'GET', '/localapi/v0/status?peers=false', options.signal)) as Status;
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    return `Waiting for Tailscale: cannot read its socket (${code ?? message})`;
  }
  const { BackendState: state, AuthURL, Self } = status;
  if (state === 'NeedsLogin') {
    return AuthURL
      ? `Log in to Tailscale to get an address: ${AuthURL}`
      : 'Waiting for Tailscale: no login link yet';
  }
  if (state === 'NeedsMachineAuth') return `Waiting for Tailscale: approve this device at ${ADMIN}/machines`;
  const name = Self?.DNSName?.replace(/\.$/, '');
  if (state !== 'Running' || !name) return `Waiting for Tailscale (${state ?? 'unknown'})`;
  // Tailscale 이 Funnel 을 켤 수 있는지 보는 것과 같은 두 권한
  const https = 'https' in (Self?.CapMap ?? {});
  const funnel = 'funnel' in (Self?.CapMap ?? {});
  if (!https || !funnel) return enableLinks(options, https, funnel);
  return { url: new URL(`https://${name}`).origin, keyExpiry: Self?.KeyExpiry };
}

/** 로그인, HTTPS, Funnel 이 다 될 때까지 기다린다. `signal` 로 그만두면 undefined. */
export async function tailscaleAddress(options: TailscaleOptions): Promise<TailscaleAddress | undefined> {
  const { clock, log, signal } = options;
  let logged = '';
  while (!signal.aborted) {
    const found = await check(options);
    if (signal.aborted) break;
    if (typeof found !== 'string') return found;
    if (found !== logged) log((logged = found));
    await new Promise<void>((resolve) => {
      const done = () => {
        cancel();
        signal.removeEventListener('abort', done);
        resolve();
      };
      const cancel = clock.after(STATUS_POLL_MS, done);
      signal.addEventListener('abort', done);
    });
  }
  return undefined;
}

export function keyExpiryLine(keyExpiry: string): string {
  return `Tailscale key expires on ${keyExpiry}. The address stops working then. Disable key expiry at ${ADMIN}/machines`;
}
