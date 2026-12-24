import type { IncomingMessage, ServerResponse } from 'node:http';
import { PROTOCOL_VERSION, SealedAnswer, type PendingRequests } from '@passknock/protocol';
import { authenticateApiCall, type DeviceAuth } from './auth.ts';
import { parseJson, readBody, send } from './http.ts';
import type { AnswerResult, LoginRequests } from './requests.ts';

export const LONG_POLL_MS = 25_000;

const ANSWER_STATUS: Record<AnswerResult, number> = { accepted: 204, unknown: 404, duplicate: 409, pc_offline: 410 };

/** 휴대폰 API. 모든 호출에 등록된 휴대폰의 서명이 있어야 한다. */
export function phoneApi(auth: DeviceAuth, requests: LoginRequests) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const body = await readBody(req);
    if (body === undefined) return send(res, 413);
    const call = { method: req.method ?? '', path: url.pathname + url.search, headers: req.headers, body };
    if (!(await authenticateApiCall(auth, call, 'phone'))) return send(res, 401);

    if (req.method === 'GET' && url.pathname === '/api/requests') {
      const pending = url.searchParams.has('wait')
        ? await requests.waitPending(LONG_POLL_MS)
        : requests.pending();
      return send(res, 200, { v: PROTOCOL_VERSION, requests: pending } satisfies PendingRequests);
    }

    const answered = /^\/api\/requests\/([^/]+)\/answer$/.exec(url.pathname);
    if (req.method === 'POST' && answered) {
      const answer = SealedAnswer.safeParse(parseJson(body));
      if (!answer.success || answer.data.requestId !== answered[1]) return send(res, 400);
      return send(res, ANSWER_STATUS[requests.answer(answer.data)]);
    }

    send(res, 404);
  };
}
