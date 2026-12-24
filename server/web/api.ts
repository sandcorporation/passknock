import { API_HEADERS, apiSigningBytes, sign, toBase64Url } from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';

/** 기기 키로 서명한 휴대폰 API 호출 */
export async function signedFetch(key: DeviceKey, method: string, path: string, body = ''): Promise<Response> {
  const time = Date.now();
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const bytes = await apiSigningBytes({ audience: location.origin, method, path, time, nonce, body });
  return fetch(path, {
    method,
    headers: {
      [API_HEADERS.device]: key.deviceId,
      [API_HEADERS.time]: String(time),
      [API_HEADERS.nonce]: nonce,
      [API_HEADERS.signature]: await sign(key.privateKey, bytes),
    },
    ...(body && { body }),
  });
}
