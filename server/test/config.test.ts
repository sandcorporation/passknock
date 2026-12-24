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

  it('허용 목록이 비면 시작하지 않는다', () => {
    expect(() => loadConfig({ ...env, PASSKNOCK_ALLOWED_USERS: ' , ' })).toThrow('PASSKNOCK_ALLOWED_USERS');
  });

  it('제공자 주소는 https 이거나 같은 기계의 http 다', () => {
    for (const issuer of ['http://id.example.com', 'id.example.com']) {
      expect(() => loadConfig({ ...env, PASSKNOCK_OIDC_ISSUER: issuer })).toThrow('PASSKNOCK_OIDC_ISSUER');
    }
    expect(loadConfig({ ...env, PASSKNOCK_OIDC_ISSUER: 'http://localhost:9000' }).oidc.issuer.port).toBe('9000');
  });
});
