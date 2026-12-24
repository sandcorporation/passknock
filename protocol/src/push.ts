import * as z from 'zod';
import { PROTOCOL_VERSION } from './version.ts';

const v = z.literal(PROTOCOL_VERSION);

/** GET /api/push. 구독을 만들 때 쓰는 서버의 VAPID 공개 키 */
export const PushConfig = z.object({ v, publicKey: z.string() });
export type PushConfig = z.infer<typeof PushConfig>;

/** PUT /api/push/subscription. 키 길이는 RFC 8291 의 P-256 점(65바이트)과 인증 비밀(16바이트)이다. */
export const PushSubscriptionRequest = z.strictObject({
  v,
  endpoint: z.string().max(2000),
  p256dh: z.base64url().length(87),
  auth: z.base64url().length(22),
});
export type PushSubscriptionRequest = z.infer<typeof PushSubscriptionRequest>;
