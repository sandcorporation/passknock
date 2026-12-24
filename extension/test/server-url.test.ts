import { describe, expect, it } from 'vitest';
import { hostPattern, serverOrigin } from '../src/server-url.ts';

describe('서버 주소', () => {
  it('https 는 받아 출처만 남긴다', () => {
    expect(serverOrigin(' https://passknock.example.com:8443/path?q=1 ', false)).toBe(
      'https://passknock.example.com:8443',
    );
  });

  it.each(['http://passknock.example.com', 'passknock.example.com', 'ws://passknock.example.com', ''])(
    '%s 는 개발 설정에서도 거절한다',
    (address) => {
      expect([serverOrigin(address, false), serverOrigin(address, true)]).toEqual([undefined, undefined]);
    },
  );

  it.each(['http://localhost:8080', 'https://localhost'])('%s 는 개발 설정에서만 받는다', (address) => {
    expect([serverOrigin(address, false), serverOrigin(address, true)]).toEqual([undefined, address]);
  });

  it('호스트 권한은 그 서버 하나만 청한다', () => {
    expect(hostPattern('http://localhost:8080')).toBe('http://localhost/*');
    expect(hostPattern('https://passknock.example.com')).toBe('https://passknock.example.com/*');
  });
});
