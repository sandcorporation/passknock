// 기기 등록·짝짓기 화면이 없는 동안, 시험이 브라우저의 키 보관소를 직접 읽고 쓴다.
import { expect, type Worker } from '@playwright/test';
import { KEYSTORE } from '@passknock/protocol/keystore';

/** 페이지와 서비스 워커 */
type Target = Pick<Worker, 'evaluate'>;

export interface BrowserDevice {
  publicKey: string;
  extractable: boolean;
}

/** 페이지와 서비스 워커 어느 쪽에서도 돈다. */
function readSelf({ database, device }: typeof KEYSTORE): Promise<BrowserDevice | null> {
  return new Promise((resolve) => {
    const open = indexedDB.open(database, 1);
    // 앱보다 먼저 빈 보관소를 만들지 않는다.
    open.onupgradeneeded = () => open.transaction!.abort();
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const get = open.result.transaction(device).objectStore(device).get('self');
      get.onsuccess = () => {
        const pair = get.result as { publicKey: string; privateKey: CryptoKey } | undefined;
        open.result.close();
        resolve(pair ? { publicKey: pair.publicKey, extractable: pair.privateKey.extractable } : null);
      };
    };
  });
}

export async function deviceKeyOf(target: Target): Promise<BrowserDevice> {
  let found: BrowserDevice | null = null;
  await expect.poll(async () => (found = await target.evaluate(readSelf, KEYSTORE))).not.toBeNull();
  return found!;
}

/** 상대의 공개 키를 고정한다. */
export async function pin(target: Target, peer: { id: string; publicKey: string }): Promise<void> {
  await target.evaluate(
    ({ keystore, id, publicKey }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(keystore.database, 1);
        open.onsuccess = () => {
          const transaction = open.result.transaction(keystore.peers, 'readwrite');
          transaction.objectStore(keystore.peers).put(publicKey, id);
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
          transaction.onerror = () => reject(new Error('pin'));
        };
      }),
    { keystore: KEYSTORE, id: peer.id, publicKey: peer.publicKey },
  );
}
