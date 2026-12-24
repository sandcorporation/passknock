import { createHash, randomBytes } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  API_HEADERS,
  apiSigningBytes,
  PROTOCOL_VERSION,
  socketAuthBytes,
  verify,
  type UnknownDevice,
} from '@passknock/protocol';
import type { Clock } from './clock.ts';
import type { Database, Device, DeviceKind } from './db.ts';

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** 토큰 값은 만들 때 한 번만 돌려주고 DB 에는 해시만 둔다. */
export function createAgentToken(db: Database, name: string, now: number): { id: string; token: string } {
  const id = randomBytes(12).toString('base64url');
  const token = `pk_${randomBytes(32).toString('base64url')}`;
  db.addAgentToken(id, name, hashToken(token), now);
  return { id, token };
}

export function authenticateAgent(db: Database, authorization: string | undefined): string | undefined {
  const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
  return token ? db.agentByTokenHash(hashToken(token)) : undefined;
}

/** 기기 시계와 벌어져도 되는 폭 */
export const API_SKEW_MS = 60_000;

export interface DeviceAuth {
  db: Database;
  clock: Clock;
  audience: string;
}

export async function authenticateApiCall(
  { db, clock, audience }: DeviceAuth,
  call: { method: string; path: string; headers: IncomingHttpHeaders; body: string },
  /** 없으면 등록된 기기면 된다. */
  kind?: DeviceKind,
): Promise<Device | undefined> {
  const header = (name: string): string => {
    const value = call.headers[name];
    return typeof value === 'string' ? value : '';
  };
  const time = Number(header(API_HEADERS.time));
  const nonce = header(API_HEADERS.nonce);
  const now = clock.now();
  if (!nonce || nonce.length > 64 || !Number.isInteger(time) || Math.abs(now - time) > API_SKEW_MS) return undefined;

  const device = db.device(header(API_HEADERS.device));
  if (!device || (kind && device.kind !== kind)) return undefined;

  const bytes = await apiSigningBytes({ audience, method: call.method, path: call.path, time, nonce, body: call.body });
  if (!(await verify(device.publicKey, header(API_HEADERS.signature), bytes))) return undefined;
  // 검증하는 사이에 폐기했으면 받지 않는다.
  if (!db.device(device.id)) return undefined;

  // 서명이 맞은 호출만 nonce 를 적는다. 시각 창이 지나면 시각 검사가 대신 막는다.
  return db.useNonce(`${device.id}:${nonce}`, time + API_SKEW_MS, now) ? device : undefined;
}

/** 거절한 호출의 401 본문. 시계 어긋남이나 틀린 서명은 까닭을 싣지 않는다. */
export function unknownDevice(db: Database, headers: IncomingHttpHeaders): UnknownDevice | undefined {
  const id = headers[API_HEADERS.device];
  return typeof id === 'string' && db.device(id) ? undefined : { v: PROTOCOL_VERSION, error: 'unknown_device' };
}

/** 모르는 확장(폐기 포함)과, 등록됐는데 서명이 안 맞는 것은 확장의 반응이 달라 나눠 알린다. */
export async function authenticateSocket(
  { db, audience }: DeviceAuth,
  auth: { deviceId: string; signature: string; nonce: string },
): Promise<Device | 'unknown_device' | 'bad_signature'> {
  const device = db.device(auth.deviceId);
  if (device?.kind !== 'extension') return 'unknown_device';
  const ok = await verify(device.publicKey, auth.signature, socketAuthBytes(audience, auth.nonce));
  // 검증하는 사이에 폐기했으면 받지 않는다.
  if (!db.device(device.id)) return 'unknown_device';
  return ok ? device : 'bad_signature';
}
