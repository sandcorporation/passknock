// 전용 탭에 주입하는 입구(page.js).
import type { FieldValues } from '@passknock/protocol';
import type { Blocker, PageTarget, PageView } from '../browser.ts';
import {
  findButton,
  findFields,
  formOriginOf,
  hasCaptcha,
  hasForeignFrame,
  hasPasskey,
  isDisabled,
  kindsOf,
  screenOf,
  type Fields,
} from './fields.ts';

/** 칸 없이 막는 것만 보일 때, 늦게 그려지는 칸을 기다리는 조용한 시간 */
const BLOCKER_QUIET_MS = 500;
/** 꺼진 단추가 값을 받고 켜지기를 기다리는 한도 */
const ENABLE_TIMEOUT_MS = 1_500;

/** `changed` 는 넣지 못했거나 누르기 전에 화면이 달라진 것, `button_disabled` 는 단추가 끝내 켜지지 않은 것 */
export type FillResult = 'clicked' | 'changed' | 'button_disabled';

export interface PageApi {
  inspect(waitMs: number, unlike?: string): Promise<Omit<PageView, 'documentId'>>;
  fill(expected: PageTarget, values: FieldValues): Promise<FillResult>;
}

declare global {
  var __passknock: PageApi;
}

function blockerOf(fields: Fields): Blocker | undefined {
  if (hasCaptcha()) return 'captcha';
  if (kindsOf(fields).length > 0) return undefined;
  if (hasPasskey()) return 'passkey';
  return hasForeignFrame() ? 'iframe' : undefined;
}

function view(fields: Fields): Omit<PageView, 'documentId'> {
  const button = findButton(fields);
  const blocker = blockerOf(fields);
  return {
    origin: location.origin,
    fieldKinds: kindsOf(fields),
    formOrigin: formOriginOf(fields, button),
    hasButton: button !== undefined,
    screen: screenOf(fields, button),
    ...(blocker && { blocker }),
  };
}

/**
 * 칸이나 캡차가 나타나면 바로, 아니면 `waitMs` 뒤에 그때의 모습을 준다.
 * `unlike` 를 주면 그것과 다른 칸이 나타날 때까지 기다린다.
 */
function inspect(waitMs: number, unlike?: string): Promise<Omit<PageView, 'documentId'>> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(quiet);
      resolve(view(findFields()));
    };
    const check = () => {
      clearTimeout(quiet);
      const fields = findFields();
      const kinds = kindsOf(fields).join();
      if ((kinds && kinds !== unlike) || hasCaptcha()) finish();
      else if (!kinds && unlike === undefined && blockerOf(fields)) quiet = setTimeout(finish, BLOCKER_QUIET_MS);
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { childList: true, subtree: true, attributes: true });
    const timer = setTimeout(finish, waitMs);
    check();
  });
}

/** `secret` 이면 비밀번호 칸일 때만 넣는다. */
function setValue(input: HTMLInputElement, value: string, secret = false): boolean {
  input.focus();
  // 초점이나 앞 칸의 입력을 받은 페이지가 칸의 종류를 바꿨으면 넣지 않는다.
  if (secret && input.type !== 'password') return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

/** `button` 이 켜지거나 한도가 지날 때까지. DOM 이 바뀔 때마다 본다. */
function untilEnabled(button: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const check = () => {
      if (!isDisabled(button) || !button.isConnected) finish();
    };
    const observer = new MutationObserver(check);
    observer.observe(button.getRootNode(), { childList: true, subtree: true, attributes: true });
    const timer = setTimeout(finish, ENABLE_TIMEOUT_MS);
    check();
  });
}

async function fill(expected: PageTarget, values: FieldValues): Promise<FillResult> {
  const fields = findFields();
  const button = findButton(fields);
  const now = view(fields);
  if (
    !button ||
    now.origin !== expected.origin ||
    now.formOrigin !== expected.formOrigin ||
    now.fieldKinds.join() !== expected.fieldKinds.join()
  ) {
    return 'changed';
  }
  const disabled = isDisabled(button);
  const { username, password, code } = fields;
  if (username) setValue(username, values.username!);
  if (password && !setValue(password, values.password!, true)) return 'changed';
  // 여러 칸이면 한 글자씩 나눠 넣는다.
  if (code?.length === 1) setValue(code[0]!, values.code!);
  else code?.forEach((box, i) => setValue(box, values.code![i] ?? ''));
  if (disabled) {
    await untilEnabled(button);
    // 기다리는 사이 페이지가 바뀔 수 있다. 누르기 직전에 다시 본다.
    const current = findFields();
    if (
      location.origin !== expected.origin ||
      findButton(current) !== button ||
      formOriginOf(current, button) !== expected.formOrigin
    ) {
      return 'changed';
    }
    if (isDisabled(button)) return 'button_disabled';
  }
  // 이 주입이 답한 뒤에 문서가 넘어가게 한다.
  setTimeout(() => button.click(), 0);
  return 'clicked';
}

globalThis.__passknock ??= { inspect, fill };
