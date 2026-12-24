// 웹 푸시. 본문 암호화와 VAPID 서명은 web-push 가 한다. 구독 주소와 비밀 키는 로그에 남기지 않는다.
import { PUSH_BODY } from '@passknock/protocol/texts';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import type { Clock } from './clock.ts';
import type { Database, PushSubscriptionRow } from './db.ts';
import type { PushTransport } from './push-transport.ts';
import { REQUEST_TTL_MS } from './requests.ts';

/** 로그인 요청 알림에 싣는 것의 전부 */
export const LOGIN_PUSH = PUSH_BODY.login;
/** 옛 서비스 워커는 받은 글을 그대로 보이므로 부호가 아니라 글로 보낸다. 기기를 가리키는 값은 싣지 않는다. */
export const NEW_PHONE_PUSH = PUSH_BODY.newPhone;
/** 꺼 둔 휴대폰도 하루 안에 켜면 받는다. */
const NEW_PHONE_TTL_MS = 24 * 60 * 60_000;
export const PUSH_TIMEOUT_MS = 10_000;
const TEST_TTL_MS = 60_000;
/** 그 기기의 구독이 더는 없다. */
const GONE = new Set([404, 410]);

export type PushResult = 'sent' | 'gone' | 'failed';

export interface Push {
  publicKey: string;
  /** 모든 휴대폰에 알린다. 결과를 기다리지 않고, 실패해도 던지지 않는다. */
  ring(): void;
  /**
   * 휴대폰이 등록된 바로 그때 부른다. 새 휴대폰은 서명한 호출 전이라 구독이 없어, 앞 휴대폰에만 간다.
   * `ring` 처럼 기다리지도 던지지도 않는다.
   */
  newPhone: () => void;
  /** 본문 없는 알림. 구독이 없으면 undefined */
  test(deviceId: string): Promise<PushResult> | undefined;
}

export interface PushOptions {
  db: Database;
  audience: string;
  clock: Clock;
  transport: PushTransport;
  log: (line: string) => void;
  closing: AbortSignal;
}

export function createPush({ db, audience, clock, transport, log, closing }: PushOptions): Push {
  const keys = db.pushKeys(generateVAPIDKeys);
  // 개발의 http 주소는 VAPID subject 가 될 수 없다.
  const subject = audience.startsWith('https:') ? audience : 'mailto:passknock@example.com';

  async function deliver(subscription: PushSubscriptionRow, payload: string | null, ttlMs: number): Promise<PushResult> {
    const timeout = new AbortController();
    const cancel = clock.after(PUSH_TIMEOUT_MS, () => timeout.abort());
    try {
      const { endpoint, p256dh, auth } = subscription;
      const details = generateRequestDetails({ endpoint, keys: { p256dh, auth } }, payload ?? undefined, {
        vapidDetails: { subject, ...keys },
        TTL: ttlMs / 1000,
        urgency: 'high',
      });
      const headers = Object.fromEntries(Object.entries(details.headers).map(([name, value]) => [name, String(value)]));
      const signal = AbortSignal.any([closing, timeout.signal]);
      const status = await transport({ endpoint, headers, body: details.body, signal });
      if (status >= 200 && status < 300) return 'sent';
      if (GONE.has(status)) {
        db.deletePushEndpoint(endpoint);
        return 'gone';
      }
      log(`push failed ${status}`);
    } catch (error) {
      // 오류 글에는 구독 주소가 섞일 수 있어 종류만 남긴다.
      log(`push failed ${error instanceof Error ? error.name : 'unknown'}`);
    } finally {
      cancel();
    }
    return 'failed';
  }

  /** 알림이 안 나가도 요청과 등록은 이어진다. */
  function broadcast(payload: string, ttlMs: number): void {
    try {
      for (const subscription of db.pushSubscriptions()) void deliver(subscription, payload, ttlMs);
    } catch (error) {
      log(`push failed ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }

  return {
    publicKey: keys.publicKey,
    ring: () => broadcast(LOGIN_PUSH, REQUEST_TTL_MS),
    newPhone: () => broadcast(NEW_PHONE_PUSH, NEW_PHONE_TTL_MS),
    test(deviceId) {
      const subscription = db.pushSubscription(deviceId);
      return subscription && deliver(subscription, null, TEST_TTL_MS);
    },
  };
}
