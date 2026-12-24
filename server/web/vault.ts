// 휴대폰에만 두는 저장값. 패스키 PRF 로 만든 키로 암호화한다. 키와 원문은 디스크에 쓰지 않고 서버는 모른다.
// 기기 키의 DB(`passknock`)는 건드리지 않는다.
import { canonical, fromUtf8, utf8, type Bytes } from '@passknock/protocol';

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
  iv: Bytes;
  ciphertext: ArrayBuffer;
}

/** 패스키의 자격 증명 id, 또는 만들어 보니 PRF 가 안 되더라는 판정 */
export type Passkey = { id: Bytes } | { unsupported: true };

export interface SavedStore {
  row(origin: string): Promise<SavedRow | undefined>;
  rows(): Promise<SavedRow[]>;
  put(row: SavedRow): Promise<void>;
  remove(origin: string): Promise<void>;
  passkey(): Promise<Passkey | undefined>;
  setPasskey(passkey: Passkey): Promise<void>;
  /** 저장값, 패스키 정보, PRF 판정을 모두 지워 처음 상태로 만든다. */
  clear(): Promise<void>;
}

export interface Passkeys {
  /** 브라우저가 플랫폼 인증기나 PRF 를 못 한다고 알리면 거짓 */
  available(): Promise<boolean>;
  /** 지문 창이 뜬다. 취소와 막힘은 던진다. */
  create(userId: Bytes, salt: Bytes): Promise<{ id: Bytes; enabled: boolean; prf?: BufferSource }>;
  get(id: Bytes, salt: Bytes): Promise<BufferSource | undefined>;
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
 * 취소·막힘·PRF 불가면 undefined. 불가로 적는 것은 만든 결과의 `enabled` 가 참이 아닐 때뿐이다.
 */
export async function unlock(
  { store, passkeys, deviceId }: Vault,
  known: { id: Bytes } | undefined,
): Promise<CryptoKey | undefined> {
  try {
    let id = known?.id;
    let prf: BufferSource | undefined;
    if (!id) {
      const made = await passkeys.create(utf8(deviceId), PRF_SALT);
      if (!made.enabled) {
        await store.setPasskey({ unsupported: true });
        return undefined;
      }
      await store.setPasskey({ id: made.id });
      ({ id, prf } = made);
    }
    prf ??= await passkeys.get(id, PRF_SALT);
    return prf && (await baseKey(prf));
  } catch {
    return undefined;
  }
}

/** 사이트마다 다른 AES 키 */
const siteKey = (base: CryptoKey, origin: string, usage: 'encrypt' | 'decrypt') =>
  crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: canonical('passknock/v1/saved-key', origin) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );

const aad = ({ origin, formOrigin }: Site): Bytes => canonical('passknock/v1/saved', origin, formOrigin);

export async function sealAccount(base: CryptoKey, site: Site, { username, password }: Account): Promise<SavedRow> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(site) },
    await siteKey(base, site.origin, 'encrypt'),
    utf8(JSON.stringify([username, password])),
  );
  return { origin: site.origin, formOrigin: site.formOrigin, iv, ciphertext };
}

/** `site` 는 저장된 줄이 아니라 서명을 확인한 묶음의 것이다. 옮겨 놓은 암호문은 풀리지 않고 던진다. */
export async function openAccount(base: CryptoKey, site: Site, { iv, ciphertext }: SavedRow): Promise<Account> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad(site) },
    await siteKey(base, site.origin, 'decrypt'),
    ciphertext,
  );
  const [username, password] = JSON.parse(fromUtf8(plain)) as [string, string];
  return { username, password };
}

const SITES = 'sites';
const PASSKEY = 'passkey';

function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open('passknock-saved', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(SITES, { keyPath: 'origin' });
    request.result.createObjectStore(PASSKEY);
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
  setPasskey: async (passkey) => {
    await transact([PASSKEY], 'readwrite', (s) => s(PASSKEY).put(passkey, 'self'));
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
  async create(userId, salt) {
    const credential = (await navigator.credentials.create({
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
  async get(id, salt) {
    const credential = (await navigator.credentials.get({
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
