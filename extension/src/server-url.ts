/** 설정에 넣은 서버 주소의 출처. `https` 만 받고, `localhost` 는 개발 설정에서만 받는다. */
export function serverOrigin(text: string, developer: boolean): string | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (url.hostname === 'localhost') {
    return developer && (url.protocol === 'http:' || url.protocol === 'https:') ? url.origin : undefined;
  }
  return url.protocol === 'https:' ? url.origin : undefined;
}

/** 그 서버에만 닿는 호스트 권한. 포트는 적지 않는다. */
export function hostPattern(origin: string): string {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}
