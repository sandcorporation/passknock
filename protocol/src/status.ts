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
export const StatusReason = z.enum(['no_fields', 'no_button']);
export type StatusReason = z.infer<typeof StatusReason>;
