import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  bundleBytes,
  deviceIdOf,
  fromUtf8,
  generateEphemeralKey,
  generateSigningKey,
  openAnswer,
  RequestBundle,
  SealedAnswer,
  sealAnswer,
  sharedSecret,
  SignedRequest,
  verifyRequest,
} from '../src/index.ts';

interface Vectors {
  extension: { publicKey: string };
  phone: { publicKey: string };
  ephemeral: { privateJwk: JsonWebKey };
  bundleBytes: string;
  signed: unknown;
  values: unknown;
  answer: unknown;
  /** 위 묶음에 `retriesLeft` 를 더한 것 */
  retry: { bundleBytes: string; signed: unknown; answer: unknown };
}

const vectors = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url), 'utf8')) as Vectors;
const signed = SignedRequest.parse(vectors.signed);
const answer = SealedAnswer.parse(vectors.answer);
const retry = SignedRequest.parse(vectors.retry.signed);
const retryAnswer = SealedAnswer.parse(vectors.retry.answer);
const before = signed.bundle.expiresAt - 1;

const ephemeralPrivateKey = () =>
  crypto.subtle.importKey('jwk', vectors.ephemeral.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);

const open = async (bundle: RequestBundle, sealed = answer, now = before) =>
  openAnswer(sealed, {
    bundle,
    ephemeralPrivateKey: await ephemeralPrivateKey(),
    phonePublicKey: vectors.phone.publicKey,
    now,
  });

/** 묶음의 항목을 하나씩 바꾼 것. `retriesLeft` 는 없는 묶음에 더한다. */
const tampered: Record<keyof RequestBundle, RequestBundle> = {
  requestId: { ...signed.bundle, requestId: 'req-vector-2' },
  origin: { ...signed.bundle, origin: 'https://evil.example.com' },
  documentId: { ...signed.bundle, documentId: '0000000000000000000000000000000000' },
  fieldKinds: { ...signed.bundle, fieldKinds: ['password'] },
  formOrigin: { ...signed.bundle, formOrigin: 'https://evil.example.com' },
  expiresAt: { ...signed.bundle, expiresAt: signed.bundle.expiresAt + 1 },
  ephemeralKey: { ...signed.bundle, ephemeralKey: vectors.phone.publicKey },
  retriesLeft: { ...signed.bundle, retriesLeft: 2 },
};

describe('고정 벡터', () => {
  it('서명 묶음의 직렬화가 고정돼 있고 항목이 여덟이다', () => {
    expect(fromUtf8(bundleBytes(signed.bundle))).toBe(vectors.bundleBytes);
    expect(Object.keys(tampered).sort()).toEqual(Object.keys(RequestBundle.shape).sort());
    expect(Object.keys(tampered)).toHaveLength(8);
  });

  it('고정 서명을 검증하고 고정 암호문을 푼다', async () => {
    await expect(verifyRequest(signed, vectors.extension.publicKey, before)).resolves.toEqual(signed.bundle);
    await expect(open(signed.bundle)).resolves.toEqual(vectors.values);
  });

  it.each(Object.entries(tampered))('%s 를 바꾸면 휴대폰이 거절한다', async (_, bundle) => {
    await expect(verifyRequest({ ...signed, bundle }, vectors.extension.publicKey, before)).rejects.toMatchObject({
      code: 'bad_signature',
    });
  });

  it.each(Object.entries(tampered))('%s 를 바꾸면 확장이 풀지 않는다', async (_, bundle) => {
    await expect(open(bundle)).rejects.toThrow();
  });

  it.each(Object.entries(tampered))('%s 는 암호문의 인증 데이터다', async (_, bundle) => {
    // 서명 검사를 건너뛰어도 복호화가 실패해야 한다.
    const { iv, ciphertext, ephemeralKey } = answer;
    const secret = await crypto.subtle.importKey(
      'raw',
      await sharedSecret(await ephemeralPrivateKey(), ephemeralKey),
      'HKDF',
      false,
      ['deriveKey'],
    );
    const key = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode('passknock/v1/answer-key') },
      secret,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const decrypt = (aad: Uint8Array<ArrayBuffer>) =>
      crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: Buffer.from(iv, 'base64url'), additionalData: aad },
        key,
        Buffer.from(ciphertext, 'base64url'),
      );
    await expect(decrypt(bundleBytes(signed.bundle))).resolves.toBeInstanceOf(ArrayBuffer);
    await expect(decrypt(bundleBytes(bundle))).rejects.toThrow();
  });
});

describe('`retriesLeft` 가 있는 고정 벡터', () => {
  it('이름표가 다른 직렬화가 고정돼 있다', () => {
    expect(fromUtf8(bundleBytes(retry.bundle))).toBe(vectors.retry.bundleBytes);
    expect(vectors.retry.bundleBytes).toContain('passknock/v1/request-retry');
  });

  it('고정 서명을 검증하고 고정 암호문을 푼다', async () => {
    await expect(verifyRequest(retry, vectors.extension.publicKey, before)).resolves.toEqual(retry.bundle);
    await expect(open(retry.bundle, retryAnswer)).resolves.toEqual(vectors.values);
  });

  const changed: [string, RequestBundle][] = [
    ['뺀', { ...retry.bundle, retriesLeft: undefined }],
    ['고친', { ...retry.bundle, retriesLeft: 1 }],
  ];

  it.each(changed)('`retriesLeft` 를 %s 묶음은 휴대폰도 확장도 받지 않는다', async (_, bundle) => {
    await expect(verifyRequest({ ...retry, bundle }, vectors.extension.publicKey, before)).rejects.toMatchObject({
      code: 'bad_signature',
    });
    await expect(open(bundle, retryAnswer)).rejects.toThrow();
  });
});

describe('거절', () => {
  it('만료된 요청은 휴대폰도 확장도 받지 않는다', async () => {
    const at = signed.bundle.expiresAt;
    await expect(verifyRequest(signed, vectors.extension.publicKey, at)).rejects.toMatchObject({ code: 'expired' });
    await expect(open(signed.bundle, answer, at)).rejects.toMatchObject({ code: 'expired' });
  });

  it('고정한 키가 아니면 서명을 받지 않는다', async () => {
    await expect(verifyRequest(signed, vectors.phone.publicKey, before)).rejects.toMatchObject({
      code: 'bad_signature',
    });
  });

  it.each(['requestId', 'signerId', 'ephemeralKey', 'iv', 'ciphertext'] as const)(
    '답의 %s 를 바꾸면 서명에서 걸린다',
    async (field) => {
      const changed = { ...answer, [field]: `${answer[field].slice(0, -4)}AAAA` };
      await expect(open(signed.bundle, changed)).rejects.toMatchObject({ code: 'bad_signature' });
    },
  );

  it('요청한 칸 종류와 다른 값은 받지 않는다', async () => {
    const phone = await generateSigningKey();
    const ephemeral = await generateEphemeralKey();
    const bundle = { ...signed.bundle, ephemeralKey: ephemeral.publicKey };
    const sealed = await sealAnswer(bundle, { password: 'x' }, {
      deviceId: await deviceIdOf(phone.publicKey),
      privateKey: phone.privateKey,
    });
    await expect(
      openAnswer(sealed, {
        bundle,
        ephemeralPrivateKey: ephemeral.privateKey,
        phonePublicKey: phone.publicKey,
        now: before,
      }),
    ).rejects.toMatchObject({ code: 'mismatch' });
  });

  it('서명 키와 임시 키의 개인 키는 추출할 수 없다', async () => {
    expect((await generateSigningKey()).privateKey.extractable).toBe(false);
    expect((await generateEphemeralKey()).privateKey.extractable).toBe(false);
  });
});
