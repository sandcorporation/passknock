export interface OidcConfig {
  issuer: URL;
  clientId: string;
  clientSecret: string;
  /** `sub`, 또는 `@` 가 있으면 확인된 이메일 */
  allowedUsers: string[];
}

/** 휴대폰과 확장이 접속하는 출처(기기 서명에 묶인다), 또는 그것을 알려 줄 Tailscale 의 LocalAPI 소켓 */
export type PublicAddress = { url: string } | { tailscaleSocket: string };

export interface Config {
  address: PublicAddress;
  databasePath: string;
  port: number;
  /** 없으면 설치 코드만으로 휴대폰을 등록한다. */
  oidc: OidcConfig | undefined;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** 평문 http 제공자는 같은 기계에 있을 때만 받는다. */
function issuerUrl(env: NodeJS.ProcessEnv): URL {
  const url = URL.parse(required(env, 'PASSKNOCK_OIDC_ISSUER'));
  if (url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) return url;
  throw new Error('PASSKNOCK_OIDC_ISSUER must be an https URL');
}

function allowedUsers(env: NodeJS.ProcessEnv): string[] {
  const users = required(env, 'PASSKNOCK_ALLOWED_USERS')
    .split(',')
    .map((user) => user.trim())
    .filter(Boolean);
  if (users.length === 0) throw new Error('PASSKNOCK_ALLOWED_USERS lists no user');
  return users;
}

const OIDC_KEYS = [
  'PASSKNOCK_OIDC_ISSUER',
  'PASSKNOCK_OIDC_CLIENT_ID',
  'PASSKNOCK_OIDC_CLIENT_SECRET',
  'PASSKNOCK_ALLOWED_USERS',
];

/** 넷이 모두 비면 쓰지 않는다. 하나라도 있으면 넷이 다 있어야 한다. */
function oidcConfig(env: NodeJS.ProcessEnv): OidcConfig | undefined {
  if (!OIDC_KEYS.some((name) => env[name])) return undefined;
  return {
    issuer: issuerUrl(env),
    clientId: required(env, 'PASSKNOCK_OIDC_CLIENT_ID'),
    clientSecret: required(env, 'PASSKNOCK_OIDC_CLIENT_SECRET'),
    allowedUsers: allowedUsers(env),
  };
}

/** 직접 넣은 주소가 이긴다. 소켓도 주소도 없으면 시작하지 않는다. */
function publicAddress(env: NodeJS.ProcessEnv): PublicAddress {
  const tailscaleSocket = env.PASSKNOCK_TAILSCALE_SOCKET;
  if (!env.PASSKNOCK_PUBLIC_URL && tailscaleSocket) return { tailscaleSocket };
  return { url: new URL(required(env, 'PASSKNOCK_PUBLIC_URL')).origin };
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    address: publicAddress(env),
    databasePath: required(env, 'PASSKNOCK_DB'),
    port: Number(env.PASSKNOCK_PORT ?? 8080),
    oidc: oidcConfig(env),
  };
}
