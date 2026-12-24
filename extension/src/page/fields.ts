// 로그인 칸과 단추 찾기. 전용 탭의 격리된 세계에서 돈다.
import type { FieldKind } from '@passknock/protocol';

const USER_HINT = /user|e-?mail|login|account|phone|(^|[^a-z])id([^a-z]|$)|loginid|아이디|이메일|전화/i;
const CODE_HINT = /otp|one.?time|verification|(auth|sms|verify|security).?code|2fa|mfa|인증/i;
const BUTTON_TEXT = /로그인|log ?in|sign ?in|다음|next|확인|continue|계속|verify|인증하기/i;
const BUTTON_SKIP = /sign ?up|회원가입|passkey|패스키|qr|google|apple|github|resend|재전송|다시 ?받기/i;
const PASSKEY = /passkey|패스키|security key|보안 ?키/i;
/** 로그인한 뒤에 패스키를 만들라고 권하는 단추 */
const PASSKEY_SETUP = /create|register|set ?up|add|later|만들|등록|설정|추가|나중/i;
const CAPTCHA = [
  '.g-recaptcha',
  '.h-captcha',
  '.cf-turnstile',
  'iframe[src*="captcha" i]',
  'iframe[src*="challenges.cloudflare.com"]',
  'img[src*="captcha" i]',
  'input[name*="captcha" i]',
  'input[placeholder*="보안문자"]',
  'input[placeholder*="자동입력"]',
].join(', ');
const PRESSABLE = 'button, input[type=submit], input[type=button], [role=button], a[class*=btn]';

export interface Fields {
  username?: HTMLInputElement;
  password?: HTMLInputElement;
  /** 한 칸, 또는 한 글자씩 받는 여러 칸 */
  code?: HTMLInputElement[];
}

function all<T extends Element>(selector: string, root: Document | ShadowRoot = document): T[] {
  const found = [...root.querySelectorAll<T>(selector)];
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) found.push(...all<T>(selector, element.shadowRoot));
  }
  return found;
}

function visible(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return box.width > 1 && box.height > 1 && style.visibility !== 'hidden' && style.opacity !== '0';
}

const editable = (input: HTMLInputElement) => visible(input) && !input.disabled && !input.readOnly;

const hint = (input: HTMLInputElement) =>
  [input.name, input.id, input.placeholder, input.getAttribute('aria-label'), input.autocomplete, input.labels?.[0]?.textContent]
    .filter(Boolean)
    .join(' ');

const oneTime = (input: HTMLInputElement) =>
  input.autocomplete === 'one-time-code' ||
  (input.type !== 'password' && input.type !== 'email' && !/username|email/.test(input.autocomplete) && CODE_HINT.test(hint(input)));

export function findFields(): Fields {
  const inputs = all<HTMLInputElement>('input').filter(
    (i) => ['text', 'email', 'tel', 'password', 'number'].includes(i.type) && editable(i),
  );
  const fields: Fields = {};
  const boxes = inputs.filter((i) => i.maxLength === 1);
  const single = inputs.find(oneTime);
  if (boxes.length >= 4) fields.code = boxes;
  else if (single) fields.code = [single];
  const rest = inputs.filter((i) => !fields.code?.includes(i));
  const password = rest.find((i) => i.type === 'password');
  if (password) fields.password = password;
  const texts = rest.filter((i) => i.type !== 'password' && i.type !== 'number');
  const username =
    texts.find((i) => /username|email/.test(i.autocomplete)) ??
    texts.find((i) => i.type === 'email' || USER_HINT.test(hint(i))) ??
    (password ? texts[0] : undefined);
  if (username) fields.username = username;
  return fields;
}

export function kindsOf(fields: Fields): FieldKind[] {
  return (['username', 'password', 'code'] as const).filter((kind) => fields[kind]);
}

const anchorOf = (fields: Fields) => fields.password ?? fields.username ?? fields.code?.[0];

const label = (element: HTMLElement) =>
  (element.innerText || (element as HTMLInputElement).value || element.getAttribute('aria-label') || '').trim();

export const isDisabled = (element: HTMLElement) =>
  element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true';

/**
 * 누를 단추. 값을 넣어야 켜지는 화면이 있어 꺼진 단추도 단추다.
 * 폼 안의 것이 밖의 것보다, 켜진 것이 꺼진 것보다, 폼의 보내기 단추가 이름으로 찾은 것보다 먼저다.
 * 밖의 「로그인」 링크가 켜져 있어도 폼의 꺼진 단추를 기다린다.
 */
export function findButton(fields: Fields): HTMLElement | undefined {
  const form = anchorOf(fields)?.form;
  const submits = [...(form?.elements ?? [])].filter(
    (e): e is HTMLButtonElement | HTMLInputElement =>
      (e instanceof HTMLButtonElement || e instanceof HTMLInputElement) && e.type === 'submit',
  );
  const named = all<HTMLElement>(PRESSABLE).filter((e) => BUTTON_TEXT.test(label(e)));
  const rank = (e: HTMLElement) => {
    const submit = (submits as HTMLElement[]).includes(e);
    return (submit || form?.contains(e) ? 4 : 0) + (isDisabled(e) ? 0 : 2) + (submit ? 1 : 0);
  };
  return [...submits, ...named]
    .filter((e) => visible(e) && !BUTTON_SKIP.test(label(e)))
    .sort((a, b) => rank(b) - rank(a))[0];
}

/**
 * 처음 아이디를 묻던 화면으로 되돌아왔는지 가르는 표식: 문서 주소(질의는 뺀다), 아이디 칸, 그 폼, 단추의 글.
 * 아이디 칸이 없으면 빈 글이다.
 */
export function screenOf(fields: Fields, button: HTMLElement | undefined): string {
  const { username } = fields;
  if (!username) return '';
  const action = username.form?.getAttribute('action');
  return JSON.stringify([
    location.origin + location.pathname,
    location.hash.startsWith('#/') ? location.hash.split('?')[0] : '',
    action ? new URL(action, document.baseURI).pathname : '',
    username.name || username.id,
    username.type,
    button ? label(button) : '',
  ]);
}

/** 눌렀을 때 폼이 값을 보내는 출처. 폼이 없으면 문서의 출처. */
export function formOriginOf(fields: Fields, button: HTMLElement | undefined): string {
  const form = anchorOf(fields)?.form;
  if (!form) return location.origin;
  // form.action 은 name="action" 칸에 가려질 수 있어 속성을 읽는다.
  const action = button?.getAttribute('formaction') || form.getAttribute('action');
  return new URL(action || location.href, document.baseURI).origin;
}

/** 풀어야 하는 캡차. 보이지 않게 점수만 매기는 것과 그 배지는 뺀다. */
export function hasCaptcha(): boolean {
  return all<HTMLElement>(CAPTCHA).some(
    (e) =>
      !(e instanceof HTMLButtonElement) &&
      visible(e) &&
      !e.closest('.grecaptcha-badge, [data-size="invisible"]') &&
      !e.getAttribute('src')?.includes('size=invisible'),
  );
}

export function hasPasskey(): boolean {
  return all<HTMLElement>(PRESSABLE).some((e) => visible(e) && PASSKEY.test(label(e)) && !PASSKEY_SETUP.test(label(e)));
}

/** 보이는 다른 출처의 iframe. 그 안의 칸은 보지 못한다. */
export function hasForeignFrame(): boolean {
  return all<HTMLIFrameElement>('iframe').some((frame) => visible(frame) && frame.contentDocument === null);
}
