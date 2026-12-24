import type { FieldKind, FieldValues, LoginStatus, RequestBundle } from '@passknock/protocol';
import { registrableDomain } from '@passknock/protocol/domain';

const FIELDS: Record<FieldKind, { label: string; type: string; autocomplete: string }> = {
  username: { label: '아이디', type: 'text', autocomplete: 'username' },
  password: { label: '비밀번호', type: 'password', autocomplete: 'current-password' },
  code: { label: '인증번호', type: 'text', autocomplete: 'one-time-code' },
};

export const STATUS: Record<LoginStatus, string> = {
  pending: '대기',
  needs_code: '이어서 입력',
  submitted: '제출',
  rejected: '사이트가 거절',
  denied: '거절',
  expired: '만료',
  unsupported: '지원 안 함',
  pc_offline: 'PC 꺼짐',
  failed: '실패',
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
  if (bundle.formOrigin !== bundle.origin) shown.push(element('p', `보내는 곳: ${new URL(bundle.formOrigin).host}`));
  return shown;
}

/** 처음 보는 호스트와 바뀐 등록 도메인은 입력칸을 열기 전에 주소를 확인한다. */
export function askConfirmation(root: HTMLElement, bundle: RequestBundle, moved: boolean): Promise<Confirmation> {
  return new Promise((resolve) => {
    const settle = (kind: Confirmation['kind']) => () => {
      root.replaceChildren();
      resolve({ kind });
    };
    const confirm = button('주소 확인', settle('confirm'));
    confirm.className = '';
    root.replaceChildren(
      ...address(bundle),
      element('p', moved ? '주소가 바뀜' : '처음 보는 사이트'),
      confirm,
      button('거절', settle('deny')),
      button('닫기', settle('close')),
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
    const saved = button('저장된 계정으로 로그인', settle('saved'));
    saved.className = '';
    root.replaceChildren(
      ...address(bundle),
      saved,
      button('직접 입력', settle('manual')),
      button('거절', settle('deny')),
      button('닫기', settle('close')),
    );
  });
}

/** 암호 관리자가 알아볼 이름·`autocomplete` 를 빼고, 키보드가 값을 배우지 않게 한다. */
function hideFromManagers(input: HTMLInputElement): void {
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
    const refused = element('p', `${STATUS.rejected} · 남은 횟수 ${bundle.retriesLeft}`);
    refused.setAttribute('role', 'alert');
    form.append(refused);
  }
  const inputs = bundle.fieldKinds.map((kind, index) => {
    const { label, type, autocomplete } = FIELDS[kind];
    const hidden = hide && kind !== 'code';
    const input = element('input');
    // WebKit 은 한 번이라도 `password` 였던 칸의 암호를 저장하자고 묻는다. 가릴 수 있으면 가린 글자 칸으로 처음부터 만든다.
    const masked = hidden && kind === 'password' && CSS.supports('-webkit-text-security', 'disc');
    if (masked) input.style.setProperty('-webkit-text-security', 'disc');
    Object.assign(input, { name: kind, id: hidden ? `field-${index}` : kind, type: masked ? 'text' : type, required: true });
    input.setAttribute('autocomplete', autocomplete);
    input.setAttribute('autocapitalize', 'none');
    if (hidden) hideFromManagers(input);
    const caption = element('label', label);
    caption.htmlFor = input.id;
    form.append(caption, input);
    return [kind, input] as const;
  });

  const box = element('input');
  Object.assign(box, { type: 'checkbox', checked: keep === true });
  if (keep !== undefined) {
    const caption = element('label');
    caption.className = 'check';
    caption.append(box, '이 휴대폰에 저장');
    form.append(caption);
  }

  return new Promise((resolve) => {
    const settle = (input: Input) => {
      root.replaceChildren();
      resolve(input);
    };
    form.append(
      element('button', '로그인'),
      button('거절', () => settle({ kind: 'deny' })),
      button('닫기', () => settle({ kind: 'close' })),
    );
    form.addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        const values: FieldValues = Object.fromEntries(inputs.map(([kind, input]) => [kind, input.value]));
        settle({ kind: 'values', values, ...(keep !== undefined && { keep: box.checked }) });
      },
      { once: true },
    );
    root.replaceChildren(form);
  });
}
