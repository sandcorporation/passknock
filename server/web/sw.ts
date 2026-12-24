// 서비스 워커. 알림만 맡는다. 파일을 가로채거나 캐시하지 않는다.
import { OPEN_REQUEST } from './sw-message.ts';

/** DOM 타입과 부딪히지 않게 여기서 쓰는 것만 적는다. */
export interface WorkerScope {
  addEventListener(type: 'push', listener: (event: PushArrived) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: NotificationClicked) => void): void;
  registration: { showNotification(title: string, options: { icon: string; tag: string; renotify: boolean }): Promise<void> };
  clients: {
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WorkerWindow[]>;
    openWindow(url: string): Promise<unknown>;
  };
}

export interface PushArrived {
  data: { text(): string } | null;
  waitUntil(work: Promise<unknown>): void;
}

export interface NotificationClicked {
  notification: { close(): void };
  waitUntil(work: Promise<unknown>): void;
}

export interface WorkerWindow {
  focus(): Promise<unknown>;
  postMessage(message: string): void;
}

const worker = self as unknown as WorkerScope;

worker.addEventListener('push', (event) => {
  // 본문 없는 푸시는 시험 알림이다. 브라우저는 푸시마다 알림을 보이라고 요구한다.
  const title = event.data?.text() || '시험 알림';
  event.waitUntil(worker.registration.showNotification(title, { icon: '/icon-192.png', tag: 'passknock', renotify: true }));
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const [open] = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!open) return worker.clients.openWindow('/');
      // 입력하던 화면을 잃지 않게 다시 읽지 않고 알려만 준다.
      open.postMessage(OPEN_REQUEST);
      return open.focus();
    })(),
  );
});
