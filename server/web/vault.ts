// 휴대폰에만 두는 저장값. 저장은 공개키로 봉하고, 개인키는 패스키 PRF 로 만든 키로만 연다.
// 개인키 원문, PRF 결과, 아이디·비밀번호는 디스크에 쓰지 않고 서버는 모른다. 기기 키의 DB(`passknock`)는 건드리지 않는다.
import {
  canonical,
  fromUtf8,
  generateEphemeralKey,
  sharedSecret,
  toBase64Url,
  utf8,
  type Bytes,
} from '@passknock/protocol';

/** 저장값을 쓸 수 있는 곳. 서명을 확인한 묶음의 출처와 보내는 곳이다. */
export interface Site {
  origin: string;
  formOrigin: string;
}

export interface Account {
  username: string;
  password: string;
}

/** 한 줄. 출처가 열쇠라 사이트마다 계정 하나다. */
export interface SavedRow extends Site {
  /** 이 줄을 봉할 때 쓰고 버린 키의 공개 점 */
  ephemeralKey: string;
  iv: Bytes;
  ciphertext: ArrayBuffer;
}

/** 저장값의 키 쌍. 개인키는 PRF 바탕 키로 감싼 것만 둔다. */
export interface SavedKeys {
  /** base64url 로 적은 P-256 공개 점 */
  publicKey: string;
  iv: Bytes;
  wrapped: ArrayBuffer;
}

/** 패스키의 자격 증명 id 와 키 쌍, 또는 만들어 보니 PRF 가 안 되더라는 판정 */
export type Passkey = { id: Bytes; keys?: SavedKeys } | { unsupported: true };

export const keysOf = (passkey: Passkey | undefined): SavedKeys | undefined =>
  passkey && 'id' in passkey ? passkey.keys : undefined;

export interface SavedStore {
  row(origin: string): Promise<SavedRow | undefined>;
  rows(): Promise<SavedRow[]>;
  put(row: SavedRow): Promise<void>;
  remove(origin: string): Promise<void>;
  passkey(): Promise<Passkey | undefined>;
  /** 지금 적힌 것을 보고 새로 적는다. 읽기와 쓰기는 한 트랜잭션이고, `change` 가 undefined 를 주면 그대로 둔다. */
  changePasskey(change: (current: Passkey | undefined) => Passkey | undefined): Promise<void>;
  /** 저장값, 패스키 정보, 키 쌍, PRF 판정을 모두 지워 처음 상태로 만든다. */
  clear(): Promise<void>;
}

export interface Passkeys {
  /** 브라우저가 플랫폼 인증기나 PRF 를 못 한다고 알리면 거짓 */
  available(): Promise<boolean>;
  /** 지문 창이 뜬다. 취소와 막힘은 던진다. `signal` 로 거두면 창을 닫고 던진다. */
  create(userId: Bytes, salt: Bytes, signal: AbortSignal): Promise<{ id: Bytes; enabled: boolean; prf?: BufferSource }>;
  get(id: Bytes, salt: Bytes, signal: AbortSignal): Promise<BufferSource | undefined>;
}

export interface Vault {
  store: SavedStore;
  passkeys: Passkeys;
  /** 패스키의 사용자 id. 다시 만들면 앞의 것을 갈아 끼운다. */
  deviceId: string;
}

const PRF_SALT = utf8('passknock/v1/saved-prf');

/** PRF 결과에서 추출할 수 없는 바탕 키를 만들고, 결과의 바이트는 지운다. */
async function baseKey(prf: BufferSource): Promise<CryptoKey> {
  const bytes = ArrayBuffer.isView(prf)
    ? new Uint8Array(prf.buffer, prf.byteOffset, prf.byteLength)
    : new Uint8Array(prf);
  try {
    return await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  } finally {
    bytes.fill(0);
  }
}

/**
 * 지문을 묻고 바탕 키를 준다. 패스키가 없으면 만든다. 사용자가 누른 자리에서 바로 부른다.
 * 취소·막힘·거둠·PRF 불가면 undefined. 불가로 적는 것은 만든 결과의 `enabled` 가 참이 아닐 때뿐이다.
 */
export async function unlock(
  { store, passkeys, deviceId }: Vault,
  known: { id: Bytes } | undefined,
  signal: AbortSignal,
): Promise<{ id: Bytes; base: CryptoKey } | undefined> {
  try {
    let id = known?.id;
    let prf: BufferSource | undefined;
    if (!id) {
      const made = await passkeys.create(utf8(deviceId), PRF_SALT, signal);
      const next: Passkey = made.enabled ? { id: made.id } : { unsupported: true };
      await store.changePasskey((current) => (keysOf(current) ? undefined : next));
      if (!made.enabled) return undefined;
      ({ id, prf } = made);
    }
    prf ??= await passkeys.get(id, PRF_SALT, signal);
    return prf && { id, base: await baseKey(prf) };
  } catch {
    return undefined;
  }
}

const AGREEMENT = { name: 'ECDH', namedCurve: 'P-256' } as const;

const hkdf = (info: Bytes) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info });

/** 개인키를 감싸는 키 */
const wrappingKey = (base: CryptoKey, usage: 'wrapKey' | 'unwrapKey') =>
  crypto.subtle.deriveKey(hkdf(utf8('passknock/v1/saved-wrap-key')), base, { name: 'AES-GCM', length: 256 }, false, [
    usage,
  ]);

/** 감싼 개인키에 공개키를 묶는다. */
const wrapping = (publicKey: string, iv: Bytes) => ({
  name: 'AES-GCM',
  iv,
  additionalData: canonical('passknock/v1/saved-private', publicKey),
});

export async function makeKeys(base: CryptoKey): Promise<SavedKeys> {
  // 감싸려면 추출할 수 있는 키여야 한다. 원문은 꺼내지 않고 감싼 뒤 버린다.
  const pair = await crypto.subtle.generateKey(AGREEMENT, true, ['deriveBits']);
  const publicKey = toBase64Url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await wrappingKey(base, 'wrapKey');
  const wrapped = await crypto.subtle.wrapKey('pkcs8', pair.privateKey, key, wrapping(publicKey, iv));
  return { publicKey, iv, wrapped };
}

/** 추출할 수 없는 개인키를 준다. 바꿔 넣은 공개키나 감싼 개인키면 던진다. */
export async function openKeys(base: CryptoKey, { publicKey, iv, wrapped }: SavedKeys): Promise<CryptoKey> {
  const key = await wrappingKey(base, 'unwrapKey');
  return crypto.subtle.unwrapKey('pkcs8', wrapped, key, wrapping(publicKey, iv), AGREEMENT, false, ['deriveBits']);
}

/**
 * 공개키가 없으면 지문을 묻고 키 쌍을 만들어 둔다. 있거나 PRF 불가인 휴대폰에는 아무것도 묻지 않는다.
 * 취소하거나 막히면 키 쌍 없이 돌아온다. 던지지 않는다.
 */
export async function ensureKeys(vault: Vault, signal: AbortSignal): Promise<void> {
  const { store } = vault;
  try {
    const passkey = await store.passkey();
    if (passkey && ('unsupported' in passkey || passkey.keys)) return;
    const opened = await unlock(vault, passkey, signal);
    if (!opened) return;
    const { id, base } = opened;
    const keys = await makeKeys(base);
    // 그 사이 다른 창이 키 쌍을 두었거나, 패스키를 바꿨거나, 지웠으면 두지 않는다.
    await store.changePasskey((current) =>
      current && 'id' in current && !current.keys && toBase64Url(current.id) === toBase64Url(id)
        ? { id, keys }
        : undefined,
    );
  } catch {
    // 저장만 못 한다.
  }
}

/** 한 줄의 AES 키. 저장할 때는 임시 개인키와 저장 공개키, 풀 때는 저장 개인키와 임시 공개키로 만든다. */
async function rowKey(
  privateKey: CryptoKey,
  peerPublicKey: string,
  { origin, formOrigin }: Site,
  usage: 'encrypt' | 'decrypt',
) {
  const secret = await crypto.subtle.importKey('raw', await sharedSecret(privateKey, peerPublicKey), 'HKDF', false, [
    'deriveKey',
  ]);
  const info = canonical('passknock/v1/saved-row-key', origin, formOrigin);
  return crypto.subtle.deriveKey(hkdf(info), secret, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

const aad = ({ origin, formOrigin }: Site): Bytes => canonical('passknock/v1/saved-row', origin, formOrigin);

/** 공개키만으로 봉한다. 지문을 묻지 않는다. */
export async function sealAccount(publicKey: string, site: Site, { username, password }: Account): Promise<SavedRow> {
  const ephemeral = await generateEphemeralKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(site) },
    await rowKey(ephemeral.privateKey, publicKey, site, 'encrypt'),
    utf8(JSON.stringify([username, password])),
  );
  return { origin: site.origin, formOrigin: site.formOrigin, ephemeralKey: ephemeral.publicKey, iv, ciphertext };
}

/** `site` 는 저장된 줄이 아니라 서명을 확인한 묶음의 것이다. 옮겨 놓은 암호문은 풀리지 않고 던진다. */
export async function openAccount(
  privateKey: CryptoKey,
  site: Site,
  { ephemeralKey, iv, ciphertext }: SavedRow,
): Promise<Account> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad(site) },
    await rowKey(privateKey, ephemeralKey, site, 'decrypt'),
    ciphertext,
  );
  const [username, password] = JSON.parse(fromUtf8(plain)) as [string, string];
  return { username, password };
}

const SITES = 'sites';
const PASSKEY = 'passkey';

function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open('passknock-saved', 2);
  request.onupgradeneeded = ({ oldVersion }) => {
    // 앞 판의 줄은 풀 수 없어 버린다. 패스키 id 와 PRF 판정은 남긴다.
    if (oldVersion > 0) request.result.deleteObjectStore(SITES);
    else request.result.createObjectStore(PASSKEY);
    request.result.createObjectStore(SITES, { keyPath: 'origin' });
  };
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('indexeddb', { cause: request.error }));
  });
}

/** 트랜잭션이 끝난 뒤에 답을 준다. */
async function transact<T>(
  names: string[],
  mode: IDBTransactionMode,
  run: (store: (name: string) => IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(names, mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(new Error('indexeddb', { cause: transaction.error }));
    });
    const request = run((name) => transaction.objectStore(name));
    await committed;
    return request.result;
  } finally {
    database.close();
  }
}

const rows = () => transact([SITES], 'readonly', (s) => s(SITES).getAll() as IDBRequest<SavedRow[]>);

export const savedStore: SavedStore = {
  row: (origin) => transact([SITES], 'readonly', (s) => s(SITES).get(origin) as IDBRequest<SavedRow | undefined>),
  rows,
  async put(row) {
    // 첫 저장 때 브라우저가 알아서 지우지 않게 부탁한다. 거절돼도 저장은 한다.
    if ((await rows()).length === 0) void navigator.storage?.persist?.().catch(() => {});
    await transact([SITES], 'readwrite', (s) => s(SITES).put(row));
  },
  remove: (origin) => transact([SITES], 'readwrite', (s) => s(SITES).delete(origin)),
  passkey: () => transact([PASSKEY], 'readonly', (s) => s(PASSKEY).get('self') as IDBRequest<Passkey | undefined>),
  changePasskey: async (change) => {
    await transact([PASSKEY], 'readwrite', (s) => {
      const store = s(PASSKEY);
      const read = store.get('self') as IDBRequest<Passkey | undefined>;
      read.onsuccess = () => {
        const next = change(read.result);
        if (next) store.put(next, 'self');
      };
      return read;
    });
  },
  clear: () =>
    transact([SITES, PASSKEY], 'readwrite', (s) => {
      s(PASSKEY).clear();
      return s(SITES).clear();
    }),
};

export const browserPasskeys: Passkeys = {
  async available() {
    if (typeof PublicKeyCredential === 'undefined') return false;
    if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
    // 옛 브라우저에는 없다. 그때는 만들어 봐야 안다.
    const capabilities = await PublicKeyCredential.getClientCapabilities?.();
    return capabilities?.['extension:prf'] !== false;
  },
  async create(userId, salt, signal) {
    const credential = (await navigator.credentials.create({
      signal,
      publicKey: {
        rp: { name: 'passknock' },
        user: { id: userId, name: 'passknock', displayName: 'passknock' },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'required',
        },
        extensions: { prf: { eval: { first: salt } } },
      },
    })) as PublicKeyCredential;
    const { prf } = credential.getClientExtensionResults();
    const first = prf?.results?.first;
    return { id: new Uint8Array(credential.rawId), enabled: prf?.enabled === true, ...(first && { prf: first }) };
  },
  async get(id, salt, signal) {
    const credential = (await navigator.credentials.get({
      signal,
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [{ type: 'public-key', id }],
        userVerification: 'required',
        extensions: { prf: { eval: { first: salt } } },
      },
    })) as PublicKeyCredential;
    return credential.getClientExtensionResults().prf?.results?.first;
  },
};
