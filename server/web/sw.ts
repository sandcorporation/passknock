// 서비스 워커. 알림만 맡는다. 파일을 가로채거나 캐시하지 않는다.
import { PUSH_BODY, textsFor } from '@passknock/protocol/texts';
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
  const texts = textsFor(navigator.language).push;
  const body = event.data?.text();
  // 아는 본문만 언어에 맞게 바꾸고, 모르는 것은 받은 그대로 보인다.
  const known: Record<string, string> = { [PUSH_BODY.login]: texts.login, [PUSH_BODY.newPhone]: texts.newPhone };
  const title = body ? (known[body] ?? body) : texts.test;
  // 새 휴대폰 알림은 모르는 기기의 등록일 수 있어 로그인 요청에 덮이지 않는다.
  const tag = body === PUSH_BODY.newPhone ? 'passknock-new-phone' : 'passknock';
  event.waitUntil(worker.registration.showNotification(title, { icon: '/icon-192.png', tag, renotify: true }));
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
