export interface OidcConfig {
  issuer: URL;
  clientId: string;
  clientSecret: string;
  /** `sub`, 또는 `@` 가 있으면 확인된 이메일 */
  allowedUsers: string[];
}

export interface Config {
  /** 휴대폰과 확장이 접속하는 출처. 기기 서명에 묶인다. */
  publicUrl: string;
  databasePath: string;
  port: number;
  oidc: OidcConfig;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} 가 필요합니다`);
  return value;
}

/** 평문 http 제공자는 같은 기계에 있을 때만 받는다. */
function issuerUrl(env: NodeJS.ProcessEnv): URL {
  const url = URL.parse(required(env, 'PASSKNOCK_OIDC_ISSUER'));
  if (url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) return url;
  throw new Error('PASSKNOCK_OIDC_ISSUER 는 https 주소여야 합니다');
}

function allowedUsers(env: NodeJS.ProcessEnv): string[] {
  const users = required(env, 'PASSKNOCK_ALLOWED_USERS')
    .split(',')
    .map((user) => user.trim())
    .filter(Boolean);
  if (users.length === 0) throw new Error('PASSKNOCK_ALLOWED_USERS 에 허용할 사용자가 없습니다');
  return users;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    publicUrl: new URL(required(env, 'PASSKNOCK_PUBLIC_URL')).origin,
    databasePath: required(env, 'PASSKNOCK_DB'),
    port: Number(env.PASSKNOCK_PORT ?? 8080),
    oidc: {
      issuer: issuerUrl(env),
      clientId: required(env, 'PASSKNOCK_OIDC_CLIENT_ID'),
      clientSecret: required(env, 'PASSKNOCK_OIDC_CLIENT_SECRET'),
      allowedUsers: allowedUsers(env),
    },
  };
}
