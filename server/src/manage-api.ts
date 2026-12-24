// 휴대폰 API 의 기기·토큰·기록. 휴대폰의 서명을 확인한 뒤에만 부른다.
import type { ServerResponse } from 'node:http';
import { PROTOCOL_VERSION, TokenRequest, type CreatedToken, type DeviceList, type History, type TokenList } from '@passknock/protocol';
import { createAgentToken, type DeviceAuth } from './auth.ts';
import { parseJson, send } from './http.ts';
import type { Revocation } from './revocation.ts';

export type ManageApi = (res: ServerResponse, route: string, body: string) => void;

export function manageApi({ db, clock }: DeviceAuth, revoke: Revocation): ManageApi {
  return (res, route, body) => {
    const v = PROTOCOL_VERSION;
    if (route === 'GET /api/devices') return send(res, 200, { v, devices: db.devices() } satisfies DeviceList);
    if (route === 'GET /api/tokens') return send(res, 200, { v, tokens: db.agentTokens() } satisfies TokenList);
    if (route === 'GET /api/history') return send(res, 200, { v, entries: db.history() } satisfies History);

    if (route === 'POST /api/tokens') {
      const wanted = TokenRequest.safeParse(parseJson(body));
      if (!wanted.success) return send(res, 400);
      const created = createAgentToken(db, wanted.data.name, clock.now());
      return send(res, 200, { v, ...created } satisfies CreatedToken);
    }

    const removed = /^DELETE \/api\/(devices|tokens)\/([^/]+)$/.exec(route);
    if (removed) {
      const [, kind, id] = removed as unknown as [string, 'devices' | 'tokens', string];
      const found = kind === 'devices' ? revoke.device(id) : revoke.token(id);
      return send(res, found ? 204 : 404);
    }

    send(res, 404);
  };
}
