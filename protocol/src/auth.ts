import { canonical, utf8, type Bytes } from './encoding.ts';
import { sha256 } from './keys.ts';

/** 확장이 웹소켓을 열 때 서버의 nonce 에 서명하는 내용. `audience` 는 접속한 서버의 출처다. */
export function socketAuthBytes(audience: string, nonce: string): Bytes {
  return canonical('passknock/v1/ws-auth', audience, nonce);
}

export interface ApiCall {
  /** 접속한 서버의 출처 */
  audience: string;
  method: string;
  /** 경로와 질의 */
  path: string;
  time: number;
  nonce: string;
  body: string;
}

export async function apiSigningBytes(call: ApiCall): Promise<Bytes> {
  return canonical(
    'passknock/v1/api',
    call.audience,
    call.method,
    call.path,
    call.time,
    call.nonce,
    await sha256(utf8(call.body)),
  );
}

export const API_HEADERS = {
  device: 'x-passknock-device',
  time: 'x-passknock-time',
  nonce: 'x-passknock-nonce',
  signature: 'x-passknock-signature',
} as const;
