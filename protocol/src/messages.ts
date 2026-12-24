import * as z from 'zod';
import { SealedAnswer } from './answer.ts';
import { SignedRequest } from './request.ts';
import { LoginStatus, StatusReason } from './status.ts';
import { PROTOCOL_VERSION } from './version.ts';

const v = z.literal(PROTOCOL_VERSION);

/** 서버 → 확장 */
export const ServerMessage = z.discriminatedUnion('type', [
  z.object({ v, type: z.literal('challenge'), nonce: z.string() }),
  z.object({ v, type: z.literal('ready') }),
  z.object({ v, type: z.literal('login.open'), requestId: z.string(), url: z.string(), expiresAt: z.number() }),
  z.object({ v, type: z.literal('login.answer'), requestId: z.string(), answer: SealedAnswer }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

/** 확장 → 서버 */
export const ExtensionMessage = z.discriminatedUnion('type', [
  z.object({ v, type: z.literal('auth'), deviceId: z.string(), signature: z.string() }),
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

/** GET /api/requests */
export const PendingRequests = z.object({ v, requests: z.array(SignedRequest) });
export type PendingRequests = z.infer<typeof PendingRequests>;
