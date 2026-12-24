import * as z from 'zod';
import { canonical, fromBase64Url, fromUtf8, toBase64Url, utf8, type Bytes } from './encoding.ts';
import { ProtocolError } from './errors.ts';
import { generateEphemeralKey, sha256, sharedSecret, sign, verify } from './keys.ts';
import { bundleBytes, type RequestBundle } from './request.ts';
import { PROTOCOL_VERSION } from './version.ts';

export const SealedAnswer = z.object({
  v: z.literal(PROTOCOL_VERSION),
  requestId: z.string().min(1),
  /** 서명한 휴대폰의 기기 id */
  signerId: z.string().min(1),
  ephemeralKey: z.string().min(1),
  iv: z.string().min(1),
  ciphertext: z.string().min(1),
  signature: z.string().min(1),
});
export type SealedAnswer = z.infer<typeof SealedAnswer>;

export const FieldValues = z.strictObject({
  username: z.string().optional(),
  password: z.string().optional(),
  code: z.string().optional(),
});
export type FieldValues = z.infer<typeof FieldValues>;

async function answerKey(privateKey: CryptoKey, peerPublicKey: string, usage: 'encrypt' | 'decrypt') {
  const secret = await crypto.subtle.importKey('raw', await sharedSecret(privateKey, peerPublicKey), 'HKDF', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8('passknock/v1/answer-key') },
    secret,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

async function answerBytes(answer: Omit<SealedAnswer, 'v' | 'signature'>, aad: Bytes): Promise<Bytes> {
  return canonical(
    'passknock/v1/answer',
    answer.requestId,
    answer.signerId,
    await sha256(aad),
    answer.ephemeralKey,
    answer.iv,
    answer.ciphertext,
  );
}

/** `bundle` 은 verifyRequest 를 통과한 것이어야 한다. */
export async function sealAnswer(
  bundle: RequestBundle,
  values: FieldValues,
  signer: { deviceId: string; privateKey: CryptoKey },
): Promise<SealedAnswer> {
  const aad = bundleBytes(bundle);
  const ephemeral = await generateEphemeralKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await answerKey(ephemeral.privateKey, bundle.ephemeralKey, 'encrypt');
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    utf8(JSON.stringify(values)),
  );
  const body = {
    requestId: bundle.requestId,
    signerId: signer.deviceId,
    ephemeralKey: ephemeral.publicKey,
    iv: toBase64Url(iv),
    ciphertext: toBase64Url(ciphertext),
  };
  return { v: PROTOCOL_VERSION, ...body, signature: await sign(signer.privateKey, await answerBytes(body, aad)) };
}

/**
 * `bundle` 은 확장이 스스로 서명해 메모리에 둔 것, `phonePublicKey` 는 고정해 둔 키다.
 * 돌려주는 값의 칸 종류는 요청한 칸 종류와 같다.
 */
export async function openAnswer(
  answer: SealedAnswer,
  expected: { bundle: RequestBundle; ephemeralPrivateKey: CryptoKey; phonePublicKey: string; now: number },
): Promise<FieldValues> {
  const { bundle } = expected;
  const aad = bundleBytes(bundle);
  if (!(await verify(expected.phonePublicKey, answer.signature, await answerBytes(answer, aad)))) {
    throw new ProtocolError('bad_signature');
  }
  if (answer.requestId !== bundle.requestId) throw new ProtocolError('mismatch');
  if (expected.now >= bundle.expiresAt) throw new ProtocolError('expired');

  let values: FieldValues;
  try {
    const key = await answerKey(expected.ephemeralPrivateKey, answer.ephemeralKey, 'decrypt');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(answer.iv), additionalData: aad },
      key,
      fromBase64Url(answer.ciphertext),
    );
    values = FieldValues.parse(JSON.parse(fromUtf8(plain)));
  } catch {
    // 원래 오류에는 평문 조각이 실릴 수 있어 넘기지 않는다.
    throw new ProtocolError('undecryptable');
  }
  const asked = [...bundle.fieldKinds].sort().join();
  if (Object.keys(values).sort().join() !== asked) throw new ProtocolError('mismatch');
  return values;
}
