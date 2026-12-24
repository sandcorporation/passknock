import { describe, expect, it } from 'vitest';
import { refusedAddress } from '../src/domain.ts';

const release = { localhost: false };
const developer = { localhost: true };

describe('값을 넣지 않는 주소', () => {
  it('https 는 받는다', () => {
    for (const settings of [release, developer]) {
      expect(refusedAddress('https://login.example.com:8443/a?b=1', settings)).toBe(false);
    }
  });

  it.each([
    'http://login.example.com/',
    'ftp://login.example.com/',
    'login.example.com',
    'https://192.0.2.1/',
    'http://127.0.0.1:8080/',
    // 루프백을 다르게 적은 것
    ...['0x7f000001', '2130706433'].map((host) => `https://${host}/`),
    'https://[2001:db8::1]/',
    'https://[::1]/',
  ])('%s 는 개발 설정에서도 거절한다', (address) => {
    expect([refusedAddress(address, release), refusedAddress(address, developer)]).toEqual([true, true]);
  });

  const local = ['localhost:8080', 'login.t-1.localhost', 'LOCALHOST.'].map((host) => `http://${host}/`);

  it.each([...local, 'https://localhost/'])('%s 는 개발 설정에서만 받는다', (address) => {
    expect([refusedAddress(address, release), refusedAddress(address, developer)]).toEqual([true, false]);
  });
});
