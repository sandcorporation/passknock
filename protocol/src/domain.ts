import { getDomain } from 'tldts';

/** 공개 접미사 목록으로 본 등록 도메인. localhost 처럼 없으면 호스트 이름 그대로. */
export function registrableDomain(hostname: string): string {
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}
