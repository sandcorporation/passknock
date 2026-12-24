import * as z from 'zod';
import { canonical, type Bytes } from './encoding.ts';
import { ProtocolError } from './errors.ts';
import { sign, verify } from './keys.ts';
import { PROTOCOL_VERSION } from './version.ts';

export const FieldKind = z.enum(['username', 'password', 'code']);
export type FieldKind = z.infer<typeof FieldKind>;

/** 확장이 서명하고, 휴대폰이 암호문의 인증 데이터로 쓰는 항목. */
export const RequestBundle = z.strictObject({
  requestId: z.string().min(1),
  origin: z.string().min(1),
  documentId: z.string().min(1),
  fieldKinds: z.array(FieldKind).min(1),
  formOrigin: z.string().min(1),
  expiresAt: z.number().int(),
  ephemeralKey: z.string().min(1),
  /** 사이트가 거절해 다시 묻는 화면에만 있다. 지금 넣는 것을 포함해 남은 횟수 */
  retriesLeft: z.number().int().min(1).max(2).optional(),
});
export type RequestBundle = z.infer<typeof RequestBundle>;

export const SignedRequest = z.object({
  v: z.literal(PROTOCOL_VERSION),
  bundle: RequestBundle,
  /** 서명한 확장의 기기 id */
  signerId: z.string().min(1),
  signature: z.string().min(1),
});
export type SignedRequest = z.infer<typeof SignedRequest>;

export function bundleBytes(b: RequestBundle): Bytes {
  const items = [b.requestId, b.origin, b.documentId, b.fieldKinds, b.formOrigin, b.expiresAt, b.ephemeralKey] as const;
  // `retriesLeft` 가 없는 묶음의 글은 전과 같고 있는 것은 이름표가 달라, 이미 있는 글이 바뀌지 않으므로 `v` 는 그대로다.
  return b.retriesLeft === undefined
    ? canonical('passknock/v1/request', ...items)
    : canonical('passknock/v1/request-retry', ...items, b.retriesLeft);
}

export async function signRequest(
  bundle: RequestBundle,
  signer: { deviceId: string; privateKey: CryptoKey },
): Promise<SignedRequest> {
  return {
    v: PROTOCOL_VERSION,
    bundle,
    signerId: signer.deviceId,
    signature: await sign(signer.privateKey, bundleBytes(bundle)),
  };
}

/** `extensionPublicKey` 는 고정해 둔 키여야 한다. 서버가 준 키를 넘기지 않는다. */
export async function verifyRequest(
  request: SignedRequest,
  extensionPublicKey: string,
  now: number,
): Promise<RequestBundle> {
  if (!(await verify(extensionPublicKey, request.signature, bundleBytes(request.bundle)))) {
    throw new ProtocolError('bad_signature');
  }
  if (now >= request.bundle.expiresAt) throw new ProtocolError('expired');
  return request.bundle;
}
