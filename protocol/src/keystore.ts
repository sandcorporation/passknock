// 확장과 휴대폰 웹이 같이 쓰는 IndexedDB 키 보관소.
import type { DeviceCall } from './device-call.ts';
import { deviceIdOf, generateSigningKey, type KeyPair } from './keys.ts';
import { trustedBy, Vouchers, type DeviceKind, type Peer } from './voucher.ts';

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

/** 페어링해 고정한 상대들. 서버가 실행 중에 주는 키는 휴대폰의 보증 없이 여기에 넣지 않는다. */
export async function pinnedPeers(): Promise<Peer[]> {
  return withStore(KEYSTORE.peers, 'readonly', (s) => s.getAll() as IDBRequest<Peer[]>);
}

export async function pinnedPublicKey(deviceId: string, kind: DeviceKind): Promise<string | undefined> {
  const peer = await withStore(KEYSTORE.peers, 'readonly', (s) => s.get(deviceId) as IDBRequest<Peer | undefined>);
  return peer?.kind === kind ? peer.publicKey : undefined;
}

/** 페어링한 서버의 출처 */
export async function pairedServer(): Promise<string | undefined> {
  return withStore(KEYSTORE.device, 'readonly', (s) => s.get('server') as IDBRequest<string | undefined>);
}

async function write(run: (device: IDBObjectStore, peers: IDBObjectStore) => void): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([KEYSTORE.device, KEYSTORE.peers], 'readwrite');
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(new Error('indexeddb', { cause: transaction.error }));
    });
    run(transaction.objectStore(KEYSTORE.device), transaction.objectStore(KEYSTORE.peers));
    await committed;
  } finally {
    database.close();
  }
}

/** 새로 페어링했다. 앞의 고정은 모두 버리고 서버와 함께 한 번에 바꾼다. */
export function replacePins(server: string, peers: Peer[]): Promise<void> {
  return write((device, store) => {
    device.put(server, 'server');
    store.clear();
    for (const peer of peers) store.put(peer, peer.deviceId);
  });
}

/** 사용자가 확인 번호를 맞춰 본 상대를 더한다. */
export function addPins(peers: Peer[]): Promise<void> {
  return write((_, store) => {
    for (const peer of peers) store.put(peer, peer.deviceId);
  });
}

/** 서버에서 내게 온 보증을 받아, 고정한 휴대폰이 서명한 것만 더 고정한다. */
export async function syncPins(audience: string, self: { deviceId: string; kind: DeviceKind }, call: DeviceCall) {
  const response = await call('GET', '/devices/vouchers');
  if (!response.ok) return;
  const { vouchers } = Vouchers.parse(await response.json());
  const added = await trustedBy(audience, self, await pinnedPeers(), vouchers);
  if (added.length > 0) await addPins(added);
}
