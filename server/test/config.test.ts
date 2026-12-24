import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

const env = {
  PASSKNOCK_PUBLIC_URL: 'https://passknock.example.com/',
  PASSKNOCK_DB: '/data/passknock.db',
  PASSKNOCK_OIDC_ISSUER: 'https://id.example.com',
  PASSKNOCK_OIDC_CLIENT_ID: 'passknock',
  PASSKNOCK_OIDC_CLIENT_SECRET: 'secret',
  PASSKNOCK_ALLOWED_USERS: ' owner , me@example.com ',
};

describe('설정', () => {
  it('OIDC 설정과 허용 목록을 읽는다', () => {
    expect(loadConfig(env).oidc).toEqual({
      issuer: new URL('https://id.example.com'),
      clientId: 'passknock',
      clientSecret: 'secret',
      allowedUsers: ['owner', 'me@example.com'],
    });
  });

  it.each(Object.keys(env))('%s 가 없으면 이름을 내고 시작하지 않는다', (name) => {
    expect(() => loadConfig({ ...env, [name]: '' })).toThrow(name);
  });

  it('주소가 비고 Tailscale 소켓이 있으면 주소는 소켓에서 읽는다. 직접 넣은 주소가 이긴다', () => {
    const socket = { PASSKNOCK_TAILSCALE_SOCKET: '/run/tailscaled.sock' };
    for (const PASSKNOCK_PUBLIC_URL of ['', undefined]) {
      expect(loadConfig({ ...env, ...socket, PASSKNOCK_PUBLIC_URL }).address).toEqual({
        tailscaleSocket: '/run/tailscaled.sock',
      });
    }
    expect(loadConfig({ ...env, ...socket }).address).toEqual({ url: 'https://passknock.example.com' });
  });

  const oidcNames = Object.keys(env).filter((name) => !['PASSKNOCK_PUBLIC_URL', 'PASSKNOCK_DB'].includes(name));
  const without = (names: string[], value: string | undefined) => ({
    ...env,
    ...Object.fromEntries(names.map((name) => [name, value])),
  });

  it.each(['', undefined])('OIDC 넷이 모두 %j 이면 OIDC 없이 뜬다', (value) => {
    expect(loadConfig(without(oidcNames, value)).oidc).toBeUndefined();
  });

  it('OIDC 넷 가운데 하나에서 셋만 있으면 시작하지 않는다', () => {
    // 비트마다 하나씩: 0(모두 비움)과 15(모두 있음)를 뺀 열넷
    for (let kept = 1; kept < 2 ** oidcNames.length - 1; kept++) {
      const missing = oidcNames.filter((_, index) => !(kept & (1 << index)));
      expect(() => loadConfig(without(missing, '')), missing.join()).toThrow(missing[0]);
    }
  });

  it('허용 목록이 비면 시작하지 않는다', () => {
    expect(() => loadConfig({ ...env, PASSKNOCK_ALLOWED_USERS: ' , ' })).toThrow('PASSKNOCK_ALLOWED_USERS');
  });

  it('제공자 주소는 https 이거나 같은 기계의 http 다', () => {
    for (const issuer of ['http://id.example.com', 'id.example.com']) {
      expect(() => loadConfig({ ...env, PASSKNOCK_OIDC_ISSUER: issuer })).toThrow('PASSKNOCK_OIDC_ISSUER');
    }
    expect(loadConfig({ ...env, PASSKNOCK_OIDC_ISSUER: 'http://localhost:9000' }).oidc?.issuer.port).toBe('9000');
  });
});
