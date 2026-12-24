// 휴대폰 API 의 알림 구독. 휴대폰의 서명을 확인한 뒤에만 부른다.
import type { ServerResponse } from 'node:http';
import { PROTOCOL_VERSION, PushSubscriptionRequest, type PushConfig } from '@passknock/protocol';
import type { Database } from './db.ts';
import { parseJson, send } from './http.ts';
import { isPublicPushEndpoint } from './push-transport.ts';
import type { Push } from './push.ts';

export type PushApi = (res: ServerResponse, route: string, body: string, phoneId: string) => Promise<void>;

export function pushApi(db: Database, push: Push): PushApi {
  return async (res, route, body, phoneId) => {
    if (route === 'GET /api/push') {
      return send(res, 200, { v: PROTOCOL_VERSION, publicKey: push.publicKey } satisfies PushConfig);
    }
    if (route === 'PUT /api/push/subscription') {
      const wanted = PushSubscriptionRequest.safeParse(parseJson(body));
      if (!wanted.success || !isPublicPushEndpoint(wanted.data.endpoint)) return send(res, 400);
      const { endpoint, p256dh, auth } = wanted.data;
      db.putPushSubscription(phoneId, { endpoint, p256dh, auth });
      return send(res, 204);
    }
    if (route === 'DELETE /api/push/subscription') {
      db.deletePushSubscription(phoneId);
      return send(res, 204);
    }
    if (route === 'POST /api/push/test') {
      const result = await push.test(phoneId);
      return send(res, result === undefined || result === 'gone' ? 404 : result === 'sent' ? 204 : 502);
    }
    send(res, 404);
  };
}
