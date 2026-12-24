// 시험용 가짜 OIDC 제공자. 화면 없이 바로 돌려보내되, 진짜 제공자가 따지는 조건(client secret, redirect_uri,
// PKCE S256, 한 번 쓰는 code)은 똑같이 따진다.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export type SigningAlg = 'RS256' | 'ES256' | 'EdDSA';

export interface FakeUser {
  sub: string;
  email?: string;
  email_verified?: boolean;
}

interface Grant {
  user: FakeUser;
  nonce: string;
  challenge: string;
  redirectUri: string;
}

export interface FakeOidc {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** 다음에 로그인하는 사람 */
  user: FakeUser;
  /** 어긋난 ID 토큰을 낸다. */
  fault: 'nonce' | 'signature' | undefined;
  /** 이메일을 ID 토큰 대신 userinfo 에만 싣는다. */
  emailInUserinfoOnly: boolean;
  close(): Promise<void>;
}

const random = () => randomBytes(16).toString('base64url');

/** 서명 가운데의 글자 하나를 바꾼다. */
function breakSignature(token: string): string {
  const at = token.lastIndexOf('.') + 10;
  return token.slice(0, at) + (token[at] === 'A' ? 'B' : 'A') + token.slice(at + 1);
}

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  let text = '';
  for await (const chunk of req as AsyncIterable<Buffer>) text += chunk.toString();
  return new URLSearchParams(text);
}

function json(res: ServerResponse, status: number, value: object): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
}

export async function startFakeOidc(alg: SigningAlg = 'RS256'): Promise<FakeOidc> {
  const keys = await generateKeyPair(alg);
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'key', use: 'sig', alg };
  const codes = new Map<string, Grant>();
  const accessTokens = new Map<string, FakeUser>();
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const oidc: FakeOidc = {
    issuer: `http://localhost:${(server.address() as AddressInfo).port}`,
    clientId: 'passknock',
    clientSecret: 'fake-client-secret',
    user: { sub: 'owner' },
    fault: undefined,
    emailInUserinfoOnly: false,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };

  function authorize(query: URLSearchParams, res: ServerResponse): void {
    const redirectUri = query.get('redirect_uri');
    const [nonce, state, challenge] = [query.get('nonce'), query.get('state'), query.get('code_challenge')];
    const valid =
      query.get('client_id') === oidc.clientId &&
      query.get('response_type') === 'code' &&
      query.get('code_challenge_method') === 'S256' &&
      query.get('scope')?.split(' ').includes('openid');
    if (!valid || !redirectUri || !nonce || !state || !challenge) return json(res, 400, { error: 'invalid_request' });
    const code = random();
    codes.set(code, { user: oidc.user, nonce, challenge, redirectUri });
    const location = new URL(redirectUri);
    location.search = new URLSearchParams({ code, state }).toString();
    res.writeHead(302, { location: location.href }).end();
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = await body(req);
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const [id, secret] = Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent);
    if (id !== oidc.clientId || secret !== oidc.clientSecret) return json(res, 401, { error: 'invalid_client' });
    const code = form.get('code') ?? '';
    const grant = codes.get(code);
    codes.delete(code);
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri')) {
      return json(res, 400, { error: 'invalid_grant' });
    }
    const { sub, ...profile } = grant.user;
    const idToken = await new SignJWT({
      ...(!oidc.emailInUserinfoOnly && profile),
      nonce: oidc.fault === 'nonce' ? random() : grant.nonce,
    })
      .setProtectedHeader({ alg, kid: jwk.kid })
      .setIssuer(oidc.issuer)
      .setAudience(oidc.clientId)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime('1m')
      .sign(keys.privateKey);
    const accessToken = random();
    accessTokens.set(accessToken, grant.user);
    json(res, 200, {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 60,
      id_token: oidc.fault === 'signature' ? breakSignature(idToken) : idToken,
    });
  }

  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', oidc.issuer);
    const handle = async () => {
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer: oidc.issuer,
          authorization_endpoint: `${oidc.issuer}/authorize`,
          token_endpoint: `${oidc.issuer}/token`,
          userinfo_endpoint: `${oidc.issuer}/userinfo`,
          jwks_uri: `${oidc.issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: [alg],
        });
      }
      if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
      if (url.pathname === '/authorize') return authorize(url.searchParams, res);
      if (url.pathname === '/token') return token(req, res);
      if (url.pathname === '/userinfo') {
        const user = accessTokens.get(req.headers.authorization?.replace(/^Bearer /i, '') ?? '');
        return user ? json(res, 200, user) : json(res, 401, { error: 'invalid_token' });
      }
      json(res, 404, {});
    };
    handle().catch(() => res.destroy());
  });

  return oidc;
}
