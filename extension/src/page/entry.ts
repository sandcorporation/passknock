// 전용 탭에 주입하는 입구(page.js).
import type { FieldValues } from '@passknock/protocol';
import type { PageTarget, PageView } from '../browser.ts';
import { findButton, findFields, formOriginOf, kindsOf, type Fields } from './fields.ts';

export interface PageApi {
  inspect(waitMs: number): Promise<Omit<PageView, 'documentId'>>;
  fill(expected: PageTarget, values: FieldValues): boolean;
}

declare global {
  var __passknock: PageApi;
}

function view(fields: Fields): Omit<PageView, 'documentId'> {
  const button = findButton(fields);
  return {
    origin: location.origin,
    fieldKinds: kindsOf(fields),
    formOrigin: formOriginOf(fields, button),
    hasButton: button !== undefined,
  };
}

/** 칸이 나타나면 바로, 아니면 `waitMs` 뒤에 그때의 모습을 준다. */
function inspect(waitMs: number): Promise<Omit<PageView, 'documentId'>> {
  return new Promise((resolve) => {
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve(view(findFields()));
    };
    const check = () => {
      if (kindsOf(findFields()).length > 0) finish();
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { childList: true, subtree: true, attributes: true });
    const timer = setTimeout(finish, waitMs);
    check();
  });
}

function setValue(input: HTMLInputElement, value: string): void {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function fill(expected: PageTarget, values: FieldValues): boolean {
  const fields = findFields();
  const button = findButton(fields);
  const now = view(fields);
  if (
    !button ||
    now.origin !== expected.origin ||
    now.formOrigin !== expected.formOrigin ||
    now.fieldKinds.join() !== expected.fieldKinds.join()
  ) {
    return false;
  }
  if (fields.password && fields.password.type !== 'password') return false;
  for (const kind of now.fieldKinds) setValue(fields[kind]!, values[kind]!);
  // 이 주입이 답한 뒤에 문서가 넘어가게 한다.
  setTimeout(() => button.click(), 0);
  return true;
}

globalThis.__passknock ??= { inspect, fill };
