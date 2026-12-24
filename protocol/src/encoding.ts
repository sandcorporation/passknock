const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export type Bytes = Uint8Array<ArrayBuffer>;

export const utf8 = (text: string): Bytes => encoder.encode(text);
export const fromUtf8 = (bytes: BufferSource): string => decoder.decode(bytes);

export function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  let binary = '';
  for (const byte of new Uint8Array(data)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Bytes {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * 서명·인증 데이터로 쓰는 결정적 직렬화. 객체 키 순서에 기대지 않도록 배열만 받고,
 * 첫 칸의 용도 이름으로 한 용도의 서명이 다른 곳에서 통하지 않게 한다.
 */
export function canonical(domain: string, ...items: (string | number | readonly string[])[]): Bytes {
  return utf8(JSON.stringify([domain, ...items]));
}
