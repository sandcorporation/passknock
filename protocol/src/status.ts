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
  // unsupported: 칸이나 단추 없음, 다른 출처의 iframe, 캡차, 패스키, https 가 아니거나 IP 인 주소
  'no_fields',
  'no_button',
  'iframe',
  'captcha',
  'passkey',
  'insecure_address',
  // failed: 에이전트가 취소, 다른 요청이 열려 있음, 시간당 한도
  'cancelled',
  'busy',
  'rate_limited',
  // failed: 값을 넣은 뒤에도 단추가 켜지지 않아 누르지 않음
  'button_disabled',
  // failed: 서버가 확장보다 오래돼 로그인을 시작하지 않음
  'server_outdated',
  // denied: 휴대폰에서 닫음, 거절한 호스트를 쉬는 중. 까닭이 없으면 휴대폰에서 거절
  'closed',
  'cooldown',
]);
export type StatusReason = z.infer<typeof StatusReason>;
