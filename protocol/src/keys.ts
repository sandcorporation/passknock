import { fromBase64Url, toBase64Url, type Bytes } from './encoding.ts';

const SIGNING = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' } as const;
const AGREEMENT = { name: 'ECDH', namedCurve: 'P-256' } as const;

export interface KeyPair {
  /** 추출 불가 */
  privateKey: CryptoKey;
  /** base64url 로 적은 P-256 공개 점 */
  publicKey: string;
}

async function exportPublic(key: CryptoKey): Promise<string> {
  return toBase64Url(await crypto.subtle.exportKey('raw', key));
}

export async function generateSigningKey(): Promise<KeyPair> {
  const pair = await crypto.subtle.generateKey(SIGNING, false, ['sign', 'verify']);
  return { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
}

export async function generateEphemeralKey(): Promise<KeyPair> {
  const pair = await crypto.subtle.generateKey(AGREEMENT, false, ['deriveBits']);
  return { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
}

export async function sign(privateKey: CryptoKey, data: Bytes): Promise<string> {
  return toBase64Url(await crypto.subtle.sign(SIGNATURE, privateKey, data));
}

const importVerifyKey = (publicKey: string) =>
  crypto.subtle.importKey('raw', fromBase64Url(publicKey), SIGNING, false, ['verify']);

/** 서명 검증에 쓸 수 있는 공개 키인지 */
export async function isSigningPublicKey(publicKey: string): Promise<boolean> {
  return importVerifyKey(publicKey).then(
    () => true,
    () => false,
  );
}

/** 키나 서명의 모양이 깨진 것도 거짓이다. */
export async function verify(publicKey: string, signature: string, data: Bytes): Promise<boolean> {
  try {
    const key = await importVerifyKey(publicKey);
    return await crypto.subtle.verify(SIGNATURE, key, fromBase64Url(signature), data);
  } catch {
    return false;
  }
}

export async function sharedSecret(privateKey: CryptoKey, peerPublicKey: string): Promise<ArrayBuffer> {
  const peer = await crypto.subtle.importKey('raw', fromBase64Url(peerPublicKey), AGREEMENT, false, []);
  return crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
}

export async function sha256(data: Bytes): Promise<string> {
  return toBase64Url(await crypto.subtle.digest('SHA-256', data));
}

/** 기기 id 는 공개 키의 지문이다. */
export async function deviceIdOf(publicKey: string): Promise<string> {
  return sha256(fromBase64Url(publicKey));
}
