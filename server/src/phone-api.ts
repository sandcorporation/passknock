import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  isFinal,
  PROTOCOL_VERSION,
  SealedAnswer,
  type PendingRequests,
  type RequestUpdate,
} from '@passknock/protocol';
import { authenticateApiCall, unknownDevice, type DeviceAuth } from './auth.ts';
import { parseJson, readBody, send } from './http.ts';
import type { ManageApi } from './manage-api.ts';
import type { pairingApi } from './pairing-api.ts';
import type { PushApi } from './push-api.ts';
import { hostOf, type LoginRequests, type PhoneResult } from './requests.ts';

export const LONG_POLL_MS = 25_000;

const RESULT_STATUS: Record<PhoneResult, number> = {
  accepted: 204,
  unknown: 404,
  duplicate: 409,
  unconfirmed: 409,
  pc_offline: 410,
};

/** 휴대폰 API. 모든 호출에 등록된 휴대폰의 서명이 있어야 한다. */
export function phoneApi(
  auth: DeviceAuth,
  requests: LoginRequests,
  manage: ManageApi,
  pairing: ReturnType<typeof pairingApi>,
  push: PushApi,
) {
  /** 휴대폰에서 확인한 적이 있는 호스트면 입력칸을 바로 연다. */
  const known = (origin: string) => auth.db.isHostConfirmed(hostOf(origin));

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const body = await readBody(req);
    if (body === undefined) return send(res, 413);
    const call = { method: req.method ?? '', path: url.pathname + url.search, headers: req.headers, body };
    const phone = await authenticateApiCall(auth, call, 'phone');
    const refuse = () => send(res, 401, unknownDevice(auth.db, req.headers));
    if (!phone) return refuse();
    if (url.pathname === '/api/pairing' || url.pathname.startsWith('/api/pairing/')) {
      return pairing.approver(phone, req, res, url, body);
    }

    const route = `${req.method} ${url.pathname}`;
    if (url.pathname === '/api/push' || url.pathname.startsWith('/api/push/')) return push(res, route, body, phone.id);

    const revoked = () => !auth.db.device(phone.id);
    const watched = /^\/api\/requests\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && watched) {
      const [, requestId = ''] = watched;
      const screen = url.searchParams.get('screen') ?? '';
      if (url.searchParams.has('wait')) await requests.waitUpdate(requestId, screen, LONG_POLL_MS, revoked);
      if (revoked()) return refuse();
      const update = requests.update(requestId, screen);
      if (!update) return send(res, 404);
      const { status, next } = update;
      return send(res, 200, {
        v: PROTOCOL_VERSION,
        status,
        ...(next && !isFinal(status) && { next: { ...next, known: !next.moved && known(next.request.bundle.origin) } }),
      } satisfies RequestUpdate);
    }

    if (req.method === 'GET' && url.pathname === '/api/requests') {
      if (url.searchParams.has('wait')) await requests.waitPending(LONG_POLL_MS, revoked);
      if (revoked()) return refuse();
      const pending = requests.pending();
      const moved = requests.moved();
      const knownHosts = [
        ...new Set(
          pending
            .filter((r) => !moved.includes(r.bundle.requestId) && known(r.bundle.origin))
            .map((r) => hostOf(r.bundle.origin)),
        ),
      ];
      return send(res, 200, { v: PROTOCOL_VERSION, requests: pending, knownHosts, moved } satisfies PendingRequests);
    }

    const action = /^\/api\/requests\/([^/]+)\/(answer|confirm|deny|close)$/.exec(url.pathname);
    if (req.method !== 'POST' || !action) return manage(res, route, body);
    const [, requestId, verb] = action as unknown as [string, string, 'answer' | 'confirm' | 'deny' | 'close'];
    // 답과 주소 확인은 휴대폰이 본 화면에만 통한다.
    const screen = url.searchParams.get('screen') ?? '';

    if (verb === 'answer') {
      const answer = SealedAnswer.safeParse(parseJson(body));
      if (!answer.success || answer.data.requestId !== requestId) return send(res, 400);
      if (answer.data.signerId !== phone.id) return send(res, 400);
      return send(res, RESULT_STATUS[requests.answer(answer.data, screen, phone.id)]);
    }
    if (verb === 'confirm') {
      // 호스트는 휴대폰이 보낸 글이 아니라 서명한 요청에서 읽는다.
      const host = requests.confirm(requestId, screen);
      if (host === undefined) return send(res, 404);
      auth.db.confirmHost(host, auth.clock.now());
      return send(res, 204);
    }
    send(res, RESULT_STATUS[requests.dismiss(requestId, verb)]);
  };
}
