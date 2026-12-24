import { getDomain } from 'tldts';

/** 공개 접미사 목록으로 본 등록 도메인. localhost 처럼 없으면 호스트 이름 그대로. */
export function registrableDomain(hostname: string): string {
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}

const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

/**
 * 값을 넣지 않는 주소인지. `https` 가 아니거나 IP 주소면 거절한다.
 * `localhost` 와 그 아래 이름은 개발 설정(`localhost: true`)에서만 `http` 까지 받는다.
 * `URL` 이 `0x7f000001` 같은 꼴을 점 표기로 바꾼 뒤에 본다.
 */
export function refusedAddress(address: string, { localhost }: { localhost: boolean }): boolean {
  const url = URL.parse(address);
  if (!url) return true;
  const hostname = url.hostname.replace(/\.$/, '');
  if (hostname.startsWith('[') || IPV4.test(hostname)) return true;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return !localhost || (url.protocol !== 'http:' && url.protocol !== 'https:');
  }
  return url.protocol !== 'https:';
}
