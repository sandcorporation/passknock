// 기기 키로 서명한 HTTP 호출. 휴대폰 웹과 확장이 같이 쓴다.
import { API_HEADERS, apiSigningBytes } from './auth.ts';
import { toBase64Url } from './encoding.ts';
import { sign } from './keys.ts';

export type DeviceCall = (method: string, path: string, body?: string, signal?: AbortSignal) => Promise<Response>;

export function deviceCall(
  audience: string,
  key: { deviceId: string; privateKey: CryptoKey },
  { fetch: send = fetch.bind(globalThis), now = () => Date.now() } = {},
): DeviceCall {
  return async (method, path, body = '', signal) => {
    const time = now();
    const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const bytes = await apiSigningBytes({ audience, method, path, time, nonce, body });
    return send(`${audience}${path}`, {
      method,
      headers: {
        [API_HEADERS.device]: key.deviceId,
        [API_HEADERS.time]: String(time),
        [API_HEADERS.nonce]: nonce,
        [API_HEADERS.signature]: await sign(key.privateKey, bytes),
      },
      ...(body && { body }),
      ...(signal && { signal }),
    });
  };
}
