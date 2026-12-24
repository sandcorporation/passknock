import * as z from 'zod';
import { SealedAnswer } from './answer.ts';
import { SignedRequest } from './request.ts';
import { LoginStatus, StatusReason } from './status.ts';
import { PROTOCOL_VERSION } from './version.ts';

const v = z.literal(PROTOCOL_VERSION);

/** 서버가 모르는 기기의 소켓을 닫거나 폐기하며 닫는 웹소켓 코드. 확장은 다시 페어링할 때까지 붙지 않는다. */
export const SOCKET_REJECTED = 4001;
/** 등록된 확장인데 서명이 맞지 않아 닫는 코드. 확장은 다시 붙는다. */
export const SOCKET_BAD_SIGNATURE = 4003;

/**
 * 확장이 보내는 메시지의 형식 번호. 서버가 새 항목이나 새 값을 알아야 로그인을 맡길 수 있게 되면 올린다.
 * 서버는 1 부터 `challenge` 의 `maxFormat` 까지 받는다. 알리지 않는 서버는 1 만 받고 까닭 `server_outdated` 를 모른다.
 */
export const MESSAGE_FORMAT = 1;

/** 휴대폰 API 의 401 본문. 모르는 기기(폐기 포함)일 때만 싣는다. 휴대폰은 이것을 받아야 저장값을 지운다. */
export const UnknownDevice = z.object({ v, error: z.literal('unknown_device') });
export type UnknownDevice = z.infer<typeof UnknownDevice>;

/** 서버 → 확장. 깔린 확장은 모르는 종류를 받으면 끊는다. 있는 메시지에 선택 항목만 더한다. */
export const ServerMessage = z.discriminatedUnion('type', [
  z.object({ v, type: z.literal('challenge'), nonce: z.string(), maxFormat: z.number().int().optional() }),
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

/** GET /auth/options. 등록되지 않은 휴대폰이 묻는다. 이 둘 말고는 싣지 않는다. */
export const EnrollOptions = z.strictObject({
  v,
  /** 로그인해야 등록할 수 있다. */
  oidc: z.boolean(),
  /** 살아 있는 설치 코드가 있다. */
  installCode: z.boolean(),
});
export type EnrollOptions = z.infer<typeof EnrollOptions>;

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
