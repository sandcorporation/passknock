// 이 기기의 알림 구독. 서버에는 휴대폰 서명으로 알린다.
import {
  deviceCall,
  fromBase64Url,
  PROTOCOL_VERSION,
  PushConfig,
  toBase64Url,
  type PushSubscriptionRequest,
} from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';
import { t } from './texts.ts';

const SUBSCRIPTION = '/api/push/subscription';

const signedFetch = (key: DeviceKey, method: string, path: string, body = '') =>
  deviceCall(location.origin, key)(method, path, body);

/** 알림을 켤 수 없는 까닭. 켤 수 있으면 undefined */
export function unavailable(): string | undefined {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    // iOS 는 홈 화면에 설치한 웹 앱에서만 푸시가 된다. iPadOS 는 Mac 으로 자신을 알린다.
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    return ios ? t.homeScreenForNotifications : t.noNotificationSupport;
  }
  return Notification.permission === 'denied' ? t.notificationsBlocked : undefined;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready;
}

async function current(): Promise<PushSubscription | null> {
  const found = await navigator.serviceWorker.getRegistration();
  return (await found?.pushManager.getSubscription()) ?? null;
}

export async function serverKey(key: DeviceKey): Promise<string> {
  const response = await signedFetch(key, 'GET', '/api/push');
  if (!response.ok) throw new Error('api');
  return PushConfig.parse(await response.json()).publicKey;
}

async function register(key: DeviceKey, subscription: PushSubscription): Promise<void> {
  const binary = (name: PushEncryptionKeyName) => toBase64Url(new Uint8Array(subscription.getKey(name)!));
  const wanted: PushSubscriptionRequest = {
    v: PROTOCOL_VERSION,
    endpoint: subscription.endpoint,
    p256dh: binary('p256dh'),
    auth: binary('auth'),
  };
  const response = await signedFetch(key, 'PUT', SUBSCRIPTION, JSON.stringify(wanted));
  if (!response.ok) throw new Error('api');
}

/** 누름 안에서 부른다. 권한은 사용자의 동작이 있어야 물을 수 있다. */
export async function turnOn(key: DeviceKey, publicKey: string): Promise<boolean> {
  if ((await Notification.requestPermission()) !== 'granted') return false;
  const worker = await registration();
  let subscription = await worker.pushManager.getSubscription();
  // 서버의 키가 바뀌었으면 옛 구독으로는 받지 못한다.
  const used = subscription?.options.applicationServerKey;
  if (used && toBase64Url(new Uint8Array(used)) !== publicKey) {
    await subscription!.unsubscribe();
    subscription = null;
  }
  subscription ??= await worker.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: fromBase64Url(publicKey),
  });
  await register(key, subscription);
  return true;
}

export async function turnOff(key: DeviceKey): Promise<void> {
  const response = await signedFetch(key, 'DELETE', SUBSCRIPTION);
  if (!response.ok) throw new Error('api');
  await (await current())?.unsubscribe();
}

export async function isOn(): Promise<boolean> {
  return !unavailable() && Notification.permission === 'granted' && (await current()) !== null;
}

/** 켜 둔 기기는 열 때마다 구독을 다시 알린다. 서버가 지웠거나 다시 등록한 기기도 되살아난다. */
export async function resync(key: DeviceKey): Promise<void> {
  if (!(await isOn())) return;
  await turnOn(key, await serverKey(key));
}

export async function sendTest(key: DeviceKey): Promise<boolean> {
  return (await signedFetch(key, 'POST', '/api/push/test')).ok;
}
