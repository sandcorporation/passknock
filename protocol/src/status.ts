import * as z from 'zod';

export const LoginStatus = z.enum([
  'pending',
  'needs_code',
  'submitted',
  'rejected',
  'denied',
  'expired',
  'unsupported',
  'pc_offline',
  'failed',
]);
export type LoginStatus = z.infer<typeof LoginStatus>;

export const isFinal = (status: LoginStatus): boolean => status !== 'pending' && status !== 'needs_code';

/** 까닭은 정해 둔 부호만 쓴다. 페이지의 글이나 입력값이 섞일 길이 없다. */
export const StatusReason = z.enum([
  // unsupported
  'no_fields',
  'no_button',
  // failed: 에이전트가 취소, 다른 요청이 열려 있음, 시간당 한도
  'cancelled',
  'busy',
  'rate_limited',
  // denied: 휴대폰에서 닫음, 거절한 호스트를 쉬는 중. 까닭이 없으면 휴대폰에서 거절
  'closed',
  'cooldown',
]);
export type StatusReason = z.infer<typeof StatusReason>;
