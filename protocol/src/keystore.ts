// 확장과 휴대폰 웹이 같이 쓰는 IndexedDB 키 보관소.
import { deviceIdOf, generateSigningKey, type KeyPair } from './keys.ts';

export const KEYSTORE = { database: 'passknock', device: 'device', peers: 'peers' } as const;

export interface DeviceKey extends KeyPair {
  deviceId: string;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('indexeddb', { cause: request.error }));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(KEYSTORE.database, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(KEYSTORE.device);
    request.result.createObjectStore(KEYSTORE.peers);
  };
  return done(request);
}

async function withStore<T>(
  name: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await done(run(database.transaction(name, mode).objectStore(name)));
  } finally {
    database.close();
  }
}

const readDevice = () =>
  withStore(KEYSTORE.device, 'readonly', (s) => s.get('self') as IDBRequest<KeyPair | undefined>);

export async function loadOrCreateDeviceKey(): Promise<DeviceKey> {
  let pair = await readDevice();
  if (!pair) {
    const fresh = await generateSigningKey();
    try {
      // add 는 이미 있으면 실패한다. 동시에 만든 쪽이 있으면 그 키를 쓴다.
      await withStore(KEYSTORE.device, 'readwrite', (s) => s.add(fresh, 'self'));
    } catch {
      // 아래에서 다시 읽는다.
    }
    pair = await readDevice();
    if (!pair) throw new Error('keystore');
  }
  return { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
}

/** 짝지어 고정한 상대의 공개 키. 서버가 실행 중에 주는 키는 여기에 넣지 않는다. */
export async function pinnedPublicKey(deviceId: string): Promise<string | undefined> {
  return withStore(KEYSTORE.peers, 'readonly', (s) => s.get(deviceId) as IDBRequest<string | undefined>);
}
