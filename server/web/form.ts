import type { FieldKind, FieldValues, RequestBundle } from '@passknock/protocol';
import { registrableDomain } from '@passknock/protocol/domain';
import { t } from './texts.ts';

const FIELDS: Record<FieldKind, { type: string; autocomplete: string }> = {
  username: { type: 'text', autocomplete: 'username' },
  password: { type: 'password', autocomplete: 'current-password' },
  code: { type: 'text', autocomplete: 'one-time-code' },
};

export type Choice = { kind: 'deny' } | { kind: 'close' };
export type Confirmation = Choice | { kind: 'confirm' };
export type SavedChoice = Choice | { kind: 'saved' } | { kind: 'manual' };
/** `keep` 은 「이 휴대폰에 저장」이 보였을 때의 상태다. */
export type Input = Choice | { kind: 'values'; values: FieldValues; keep?: boolean };

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(text: string, pressed: () => void): HTMLButtonElement {
  const node = element('button', text);
  node.type = 'button';
  node.className = 'secondary';
  node.addEventListener('click', pressed, { once: true });
  return node;
}

/** 등록 도메인을 크게, 전체 호스트를 아래에. `URL` 이 국제화 도메인을 punycode 로 바꾼다. */
function address(bundle: RequestBundle): HTMLElement[] {
  const origin = new URL(bundle.origin);
  const host = element('p', origin.host);
  host.className = 'host';
  const shown = [element('h1', registrableDomain(origin.hostname)), host];
  if (bundle.formOrigin !== bundle.origin) shown.push(element('p', t.sendsTo(new URL(bundle.formOrigin).host)));
  return shown;
}

/** 처음 보는 호스트와 바뀐 등록 도메인은 입력칸을 열기 전에 주소를 확인한다. */
export function askConfirmation(root: HTMLElement, bundle: RequestBundle, moved: boolean): Promise<Confirmation> {
  return new Promise((resolve) => {
    const settle = (kind: Confirmation['kind']) => () => {
      root.replaceChildren();
      resolve({ kind });
    };
    const confirm = button(t.confirmAddress, settle('confirm'));
    confirm.className = '';
    root.replaceChildren(
      ...address(bundle),
      element('p', moved ? t.addressMoved : t.newSite),
      confirm,
      button(t.deny, settle('deny')),
      button(t.close, settle('close')),
    );
  });
}

/** 저장값이 있는 화면. 누르기 전에는 아무것도 보내지 않는다. */
export function askSaved(root: HTMLElement, bundle: RequestBundle): Promise<SavedChoice> {
  return new Promise((resolve) => {
    const settle = (kind: SavedChoice['kind']) => () => {
      root.replaceChildren();
      resolve({ kind });
    };
    const saved = button(t.useSaved, settle('saved'));
    saved.className = '';
    root.replaceChildren(
      ...address(bundle),
      saved,
      button(t.typeInstead, settle('manual')),
      button(t.deny, settle('deny')),
      button(t.close, settle('close')),
    );
  });
}

const withoutBreaks = (value: string): string => value.replace(/[\r\n]/g, '');

/**
 * `<input>` 처럼 움직이는 한 줄 `<textarea>`. Safari 의 로그인 자동 완성은 `<input>` 을 대상으로 한다고 보고 피한다.
 */
function lineField(form: HTMLFormElement): HTMLTextAreaElement {
  const field = element('textarea');
  field.rows = 1;
  field.wrap = 'off';
  field.enterKeyHint = 'go';
  field.addEventListener('keydown', (event) => {
    // WebKit 은 조합을 끝내는 Enter 를 `isComposing` 없이 229 로 알리기도 한다.
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    form.requestSubmit();
  });
  field.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') event.preventDefault();
  });
  field.addEventListener('input', () => {
    // 값을 다시 넣으면 되돌리기가 끊긴다. 줄바꿈이 들어왔을 때만 고친다.
    const value = withoutBreaks(field.value);
    if (value === field.value) return;
    const caret = withoutBreaks(field.value.slice(0, field.selectionEnd)).length;
    field.value = value;
    field.setSelectionRange(caret, caret);
  });
  return field;
}

/** 암호 관리자가 알아볼 이름·`autocomplete` 를 빼고, 키보드가 값을 배우지 않게 한다. */
function hideFromManagers(input: HTMLInputElement | HTMLTextAreaElement): void {
  input.removeAttribute('name');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocorrect', 'off');
  input.spellcheck = false;
}

/** 서명을 확인한 묶음을 보이고, 입력이 제출되면 값을 준다. 화면의 값은 바로 지운다. */
export function askValues(
  root: HTMLElement,
  bundle: RequestBundle,
  { keep, hide }: { keep?: boolean; hide: boolean },
): Promise<Input> {
  const form = element('form');
  form.autocomplete = 'off';
  form.append(...address(bundle));
  if (bundle.retriesLeft !== undefined) {
    const refused = element('p', `${t.status.rejected} · ${t.retriesLeft(bundle.retriesLeft)}`);
    refused.setAttribute('role', 'alert');
    form.append(refused);
  }
  const inputs = bundle.fieldKinds.map((kind, index) => {
    const { type, autocomplete } = FIELDS[kind];
    const hidden = hide && kind !== 'code';
    // 글자 가림을 모르는 브라우저는 비밀번호를 `<textarea>` 에 받을 수 없어, 칸을 바꾸지 않는다.
    const asLine = hidden && CSS.supports('-webkit-text-security', 'disc');
    // WebKit 은 한 번이라도 `password` 였던 칸의 암호를 저장하자고 묻는다. 가릴 수 있으면 처음부터 가린 칸으로 만든다.
    const input = asLine ? lineField(form) : Object.assign(element('input'), { name: kind, type });
    if (asLine && kind === 'password') input.style.setProperty('-webkit-text-security', 'disc');
    Object.assign(input, { id: hidden ? `field-${index}` : kind, required: true });
    input.setAttribute('autocomplete', autocomplete);
    input.setAttribute('autocapitalize', 'none');
    if (hidden) hideFromManagers(input);
    const caption = element('label', t.fields[kind]);
    caption.htmlFor = input.id;
    form.append(caption, input);
    return [kind, input] as const;
  });

  const box = element('input');
  Object.assign(box, { type: 'checkbox', checked: keep === true });
  if (keep !== undefined) {
    const caption = element('label');
    caption.className = 'check';
    caption.append(box, t.saveOnPhone);
    form.append(caption);
  }

  return new Promise((resolve) => {
    const settle = (input: Input) => {
      root.replaceChildren();
      resolve(input);
    };
    form.append(
      element('button', t.logIn),
      button(t.deny, () => settle({ kind: 'deny' })),
      button(t.close, () => settle({ kind: 'close' })),
    );
    form.addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        const values: FieldValues = Object.fromEntries(inputs.map(([kind, input]) => [kind, withoutBreaks(input.value)]));
        settle({ kind: 'values', values, ...(keep !== undefined && { keep: box.checked }) });
      },
      { once: true },
    );
    root.replaceChildren(form);
  });
}
