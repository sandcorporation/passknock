export interface Config {
  /** 휴대폰과 확장이 접속하는 출처. 기기 서명에 묶인다. */
  publicUrl: string;
  databasePath: string;
  port: number;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} 가 필요합니다`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    publicUrl: new URL(required(env, 'PASSKNOCK_PUBLIC_URL')).origin,
    databasePath: required(env, 'PASSKNOCK_DB'),
    port: Number(env.PASSKNOCK_PORT ?? 8080),
  };
}
