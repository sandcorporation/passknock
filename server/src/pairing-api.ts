// 페어링의 HTTP 길. 새 기기의 `/pair` 는 서명이 없고, 승인하는 `/api/pairing` 은 휴대폰의 서명이 있어야 한다.
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ApproverReveal,
  deviceIdOf,
  isSigningPublicKey,
  JoinerReveal,
  PairingApproval,
  PairingCommit,
  PROTOCOL_VERSION,
  verifyVoucher,
  type Voucher,
} from '@passknock/protocol';
import { authenticateApiCall, unknownDevice, type DeviceAuth } from './auth.ts';
import type { Device } from './db.ts';
import { parseJson, readBody, send } from './http.ts';
import type { PairingResult, Pairings } from './pairing.ts';

export const PAIRING_POLL_MS = 25_000;

const STATUS: Record<PairingResult, number> = { ok: 204, unknown: 404, conflict: 409 };

export function pairingApi(auth: DeviceAuth, pairings: Pairings, phoneAdded: () => void) {
  const { db, clock, audience } = auth;

  async function changed(url: URL): Promise<void> {
    const after = url.searchParams.get('after');
    if (after !== null) await pairings.wait(Number(after), PAIRING_POLL_MS);
  }

  async function approve(phone: Device, pairingId: string, { approval, vouchers }: PairingApproval) {
    const pairing = pairings.get(pairingId);
    if (!pairing) return 404;
    const { joiner, approver, approverId, status } = pairing;
    if (status !== 'open' || approverId !== phone.id || !joiner || !approver) return 409;

    const signed = async (voucher: Voucher) =>
      voucher.signerId === phone.id && (await verifyVoucher(audience, voucher, phone.publicKey));
    const joinerId = await deviceIdOf(joiner.publicKey);
    const forJoiner = approval.kind === joiner.kind && approval.publicKey === joiner.publicKey;
    if (!forJoiner || approval.to !== joinerId || !(await signed(approval))) return 400;
    const introduced: { voucher: Voucher; subjectId: string }[] = [];
    for (const voucher of vouchers) {
      if (!(await signed(voucher)) || !(await isSigningPublicKey(voucher.publicKey))) return 400;
      introduced.push({ voucher, subjectId: await deviceIdOf(voucher.publicKey) });
    }

    // 여기부터는 기다리지 않는다. 그 사이 취소된 페어링을 등록하지 않는다.
    if (pairings.get(pairingId) !== pairing) return 409;
    let added = false;
    const result = db.transaction(() => {
      // 검증하는 사이에 폐기한 휴대폰의 승인은 받지 않는다.
      if (!db.device(phone.id)) return 401;
      const known = db.device(joinerId);
      if (known && known.kind !== joiner.kind) return 409;
      if (!known) {
        db.insertDevice({ id: joinerId, kind: joiner.kind, publicKey: joiner.publicKey }, clock.now());
        added = true;
      }
      for (const { voucher, subjectId } of introduced) {
        // 휴대폰이 아직 고정하고 있어도 등록이 끊긴 기기는 소개하지 않는다.
        if (db.device(voucher.to) && db.device(subjectId)) db.putVoucher(voucher, subjectId);
      }
      return STATUS[pairings.approve(pairingId, approval)];
    });
    // 등록이 확정된 뒤에 알린다.
    if (added && joiner.kind === 'phone') phoneAdded();
    return result;
  }

  return {
    /** 새 기기. 다른 출처의 페이지는 JSON 본문을 preflight 없이 보낼 수 없다. */
    async joiner(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
      const [, , pairingId, action] = url.pathname.split('/');
      if (req.method === 'GET' && pairingId && !action) {
        if (!pairings.get(pairingId)) return send(res, 404);
        await changed(url);
        const pairing = pairings.get(pairingId);
        if (!pairing) return send(res, 404);
        return send(res, 200, { v: PROTOCOL_VERSION, revision: pairings.revision, pairing });
      }
      if (req.method !== 'POST') return send(res, 404);
      if (req.headers['content-type'] !== 'application/json') return send(res, 415);
      const body = await readBody(req);
      if (body === undefined) return send(res, 413);
      const json = parseJson(body);

      if (!pairingId) {
        const commit = PairingCommit.safeParse(json);
        if (!commit.success) return send(res, 400);
        const started = pairings.start(commit.data.commitment);
        return started ? send(res, 201, { v: PROTOCOL_VERSION, pairingId: started }) : send(res, 409);
      }
      if (action === 'cancel') return send(res, STATUS[pairings.end(pairingId, 'cancelled')]);
      if (action === 'reveal') {
        const reveal = JoinerReveal.safeParse(json);
        if (!reveal.success || !(await isSigningPublicKey(reveal.data.publicKey))) return send(res, 400);
        const { kind, publicKey, nonce } = reveal.data;
        return send(res, STATUS[pairings.revealJoiner(pairingId, { kind, publicKey, nonce })]);
      }
      send(res, 404);
    },

    /** 서명을 확인한 휴대폰의 `/api/pairing` */
    async approver(phone: Device, req: IncomingMessage, res: ServerResponse, url: URL, body: string): Promise<void> {
      const [, , , pairingId, action] = url.pathname.split('/');
      if (req.method === 'GET' && !pairingId) {
        await changed(url);
        // 기다리는 사이에 폐기한 휴대폰에는 주지 않는다.
        if (!db.device(phone.id)) return send(res, 401, unknownDevice(db, req.headers));
        return send(res, 200, { v: PROTOCOL_VERSION, revision: pairings.revision, pairing: pairings.current() });
      }
      if (req.method !== 'POST' || !pairingId) return send(res, 404);
      if (action === 'deny') return send(res, STATUS[pairings.end(pairingId, 'denied')]);
      const json = parseJson(body);
      if (action === 'commit') {
        const commit = PairingCommit.safeParse(json);
        if (!commit.success) return send(res, 400);
        return send(res, STATUS[pairings.commit(pairingId, phone.id, commit.data.commitment)]);
      }
      if (action === 'reveal') {
        const reveal = ApproverReveal.safeParse(json);
        // 휴대폰은 자기가 서명한 키만 연다.
        if (!reveal.success || reveal.data.publicKey !== phone.publicKey) return send(res, 400);
        const { publicKey, nonce } = reveal.data;
        return send(res, STATUS[pairings.revealApprover(pairingId, phone.id, { publicKey, nonce })]);
      }
      if (action === 'approve') {
        const approval = PairingApproval.safeParse(json);
        if (!approval.success) return send(res, 400);
        const status = await approve(phone, pairingId, approval.data);
        return send(res, status, status === 401 ? unknownDevice(db, req.headers) : undefined);
      }
      send(res, 404);
    },

    /** 휴대폰과 확장이 자기에게 온 보증을 받아 간다. */
    async vouchers(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
      const call = { method: req.method ?? '', path: url.pathname + url.search, headers: req.headers, body: '' };
      const device = await authenticateApiCall(auth, call);
      if (!device) return send(res, 401, unknownDevice(db, req.headers));
      if (req.method !== 'GET') return send(res, 404);
      send(res, 200, { v: PROTOCOL_VERSION, vouchers: db.vouchersFor(device.id) });
    },
  };
}
