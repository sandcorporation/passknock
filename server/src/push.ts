// 웹 푸시. 본문 암호화와 VAPID 서명은 web-push 가 한다. 구독 주소와 비밀 키는 로그에 남기지 않는다.
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import type { Clock } from './clock.ts';
import type { Database, PushSubscriptionRow } from './db.ts';
import type { PushTransport } from './push-transport.ts';
import { REQUEST_TTL_MS } from './requests.ts';

/** 로그인 요청 알림에 싣는 것의 전부 */
export const LOGIN_PUSH = '로그인 요청';
export const PUSH_TIMEOUT_MS = 10_000;
const TEST_TTL_MS = 60_000;
/** 그 기기의 구독이 더는 없다. */
const GONE = new Set([404, 410]);

export type PushResult = 'sent' | 'gone' | 'failed';

export interface Push {
  publicKey: string;
  /** 모든 휴대폰에 알린다. 결과를 기다리지 않고, 실패해도 던지지 않는다. */
  ring(): void;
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

  return {
    publicKey: keys.publicKey,
    ring() {
      try {
        for (const subscription of db.pushSubscriptions()) void deliver(subscription, LOGIN_PUSH, REQUEST_TTL_MS);
      } catch (error) {
        // 알림이 안 나가도 요청은 이어진다.
        log(`push failed ${error instanceof Error ? error.name : 'unknown'}`);
      }
    },
    test(deviceId) {
      const subscription = db.pushSubscription(deviceId);
      return subscription && deliver(subscription, null, TEST_TTL_MS);
    },
  };
}
