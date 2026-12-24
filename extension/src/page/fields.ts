// 로그인 칸과 단추 찾기. 전용 탭의 격리된 세계에서 돈다.
import type { FieldKind } from '@passknock/protocol';

const USER_HINT = /user|e-?mail|login|account|phone|(^|[^a-z])id([^a-z]|$)|loginid|아이디|이메일|전화/i;
const BUTTON_TEXT = /로그인|log ?in|sign ?in|다음|next|확인|continue|계속/i;
const BUTTON_SKIP = /sign ?up|회원가입|passkey|패스키|qr|google|apple|github/i;

export type Fields = Partial<Record<FieldKind, HTMLInputElement>>;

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

export function findFields(): Fields {
  const inputs = all<HTMLInputElement>('input').filter(
    (i) => ['text', 'email', 'tel', 'password'].includes(i.type) && editable(i),
  );
  const fields: Fields = {};
  const password = inputs.find((i) => i.type === 'password');
  if (password) fields.password = password;
  const texts = inputs.filter((i) => i.type !== 'password');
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

const anchorOf = (fields: Fields) => fields.password ?? fields.username;

const label = (element: HTMLElement) =>
  (element.innerText || (element as HTMLInputElement).value || element.getAttribute('aria-label') || '').trim();

export function findButton(fields: Fields): HTMLElement | undefined {
  const usable = (e: HTMLElement) => visible(e) && !(e as HTMLButtonElement).disabled && !BUTTON_SKIP.test(label(e));
  const submit = [...(anchorOf(fields)?.form?.elements ?? [])].find(
    (e): e is HTMLButtonElement | HTMLInputElement =>
      (e instanceof HTMLButtonElement || e instanceof HTMLInputElement) && e.type === 'submit' && usable(e),
  );
  if (submit) return submit;
  return all<HTMLElement>('button, input[type=submit], input[type=button], [role=button], a[class*=btn]')
    .filter(usable)
    .find((e) => BUTTON_TEXT.test(label(e)));
}

/** 눌렀을 때 폼이 값을 보내는 출처. 폼이 없으면 문서의 출처. */
export function formOriginOf(fields: Fields, button: HTMLElement | undefined): string {
  const form = anchorOf(fields)?.form;
  if (!form) return location.origin;
  // form.action 은 name="action" 칸에 가려질 수 있어 속성을 읽는다.
  const action = button?.getAttribute('formaction') || form.getAttribute('action');
  return new URL(action || location.href, document.baseURI).origin;
}
