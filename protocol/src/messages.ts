import * as z from 'zod';
import { SealedAnswer } from './answer.ts';
import { SignedRequest } from './request.ts';
import { LoginStatus, StatusReason } from './status.ts';
import { PROTOCOL_VERSION } from './version.ts';

const v = z.literal(PROTOCOL_VERSION);

/** 서버가 확장의 서명을 받지 않거나 폐기하며 닫는 웹소켓 코드. 확장은 다시 페어링할 때까지 붙지 않는다. */
export const SOCKET_REJECTED = 4001;

/** 서버 → 확장 */
/** 휴대폰 API 의 401 본문. 모르는 기기(폐기 포함)일 때만 싣는다. 휴대폰은 이것을 받아야 저장값을 지운다. */
export const UnknownDevice = z.object({ v, error: z.literal('unknown_device') });
export type UnknownDevice = z.infer<typeof UnknownDevice>;

export const ServerMessage = z.discriminatedUnion('type', [
  z.object({ v, type: z.literal('challenge'), nonce: z.string() }),
  z.object({ v, type: z.literal('ready') }),
  z.object({ v, type: z.literal('login.open'), requestId: z.string(), url: z.string(), expiresAt: z.number() }),
  z.object({ v, type: z.literal('login.answer'), requestId: z.string(), answer: SealedAnswer }),
  /** 서버 쪽에서 끝난 요청. 확장은 전용 탭을 닫는다. */
  z.object({ v, type: z.literal('login.cancel'), requestId: z.string() }),
  z.object({ v, type: z.literal('pong') }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

/** 확장 → 서버 */
export const ExtensionMessage = z.discriminatedUnion('type', [
  z.object({
    v,
    type: z.literal('auth'),
    deviceId: z.string(),
    signature: z.string(),
    /** 아직 기억하는 요청. 여기 없는 이 확장의 요청은 키를 잃은 것이다. */
    holding: z.array(z.string()),
  }),
  z.object({ v, type: z.literal('ping') }),
  z.object({ v, type: z.literal('login.request'), request: SignedRequest }),
  z.object({
    v,
    type: z.literal('login.status'),
    requestId: z.string(),
    status: LoginStatus,
    reason: StatusReason.optional(),
  }),
]);
export type ExtensionMessage = z.infer<typeof ExtensionMessage>;

/** POST /auth/phone */
export const PhoneRegistration = z.strictObject({
  v,
  code: z.string().min(1).max(64),
  publicKey: z.string().min(1).max(200),
});
export type PhoneRegistration = z.infer<typeof PhoneRegistration>;

/** GET /api/requests */
export const PendingRequests = z.object({
  v,
  requests: z.array(SignedRequest),
  /** 위 요청들의 호스트 가운데 휴대폰에서 확인한 적이 있는 것 */
  knownHosts: z.array(z.string()),
  /** 이어 입력하다가 등록 도메인이 바뀌어 다시 확인해야 하는 요청의 id */
  moved: z.array(z.string()),
});
export type PendingRequests = z.infer<typeof PendingRequests>;

/**
 * GET /api/requests/:id?screen=… 의 답. `screen` 은 지금 보는 화면의 묶음 임시 키다.
 * `wait` 를 주면 다음 화면이 오거나 요청이 끝날 때까지 서버가 붙든다.
 */
export const RequestUpdate = z.object({
  v,
  status: LoginStatus,
  /** 보는 것과 다른 화면 */
  next: z.object({ request: SignedRequest, known: z.boolean(), moved: z.boolean() }).optional(),
});
export type RequestUpdate = z.infer<typeof RequestUpdate>;

const DeviceInfo = z.object({ id: z.string(), kind: z.enum(['phone', 'extension']), createdAt: z.number() });

/** GET /api/devices */
export const DeviceList = z.object({ v, devices: z.array(DeviceInfo) });
export type DeviceList = z.infer<typeof DeviceList>;

/** 에이전트 토큰의 이름 */
const AgentName = z.string().trim().min(1).max(64);

/** POST /api/tokens */
export const TokenRequest = z.strictObject({ v, name: AgentName });
export type TokenRequest = z.infer<typeof TokenRequest>;

/** POST /api/tokens 의 답. 토큰 값은 여기서만 나간다. */
export const CreatedToken = z.object({ v, id: z.string(), token: z.string() });
export type CreatedToken = z.infer<typeof CreatedToken>;

const TokenInfo = z.object({ id: z.string(), name: z.string(), createdAt: z.number() });

/** GET /api/tokens */
export const TokenList = z.object({ v, tokens: z.array(TokenInfo) });
export type TokenList = z.infer<typeof TokenList>;

/** 끝난 요청 한 줄. 주소의 경로와 질의는 담지 않는다. */
export const HistoryEntry = z.object({ endedAt: z.number(), agent: z.string(), host: z.string(), status: LoginStatus });
export type HistoryEntry = z.infer<typeof HistoryEntry>;

/** GET /api/history. 최근 것부터. */
export const History = z.object({ v, entries: z.array(HistoryEntry) });
export type History = z.infer<typeof History>;
