import type { FieldKind, FieldValues, RequestBundle } from '@passknock/protocol';

const FIELDS: Record<FieldKind, { label: string; type: string; autocomplete: string }> = {
  username: { label: '아이디', type: 'text', autocomplete: 'username' },
  password: { label: '비밀번호', type: 'password', autocomplete: 'current-password' },
  code: { label: '인증번호', type: 'text', autocomplete: 'one-time-code' },
};

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

/** 서명을 확인한 묶음을 보이고, 입력이 제출되면 값을 준다. 화면의 값은 바로 지운다. */
export function askValues(root: HTMLElement, bundle: RequestBundle): Promise<FieldValues> {
  const form = element('form');
  form.autocomplete = 'off';
  form.append(element('h1', bundle.origin));
  if (bundle.formOrigin !== bundle.origin) form.append(element('p', `보내는 곳: ${bundle.formOrigin}`));
  const inputs = bundle.fieldKinds.map((kind) => {
    const { label, type, autocomplete } = FIELDS[kind];
    const input = element('input');
    Object.assign(input, { name: kind, id: kind, type, required: true });
    input.setAttribute('autocomplete', autocomplete);
    input.setAttribute('autocapitalize', 'none');
    const caption = element('label', label);
    caption.htmlFor = kind;
    form.append(caption, input);
    return [kind, input] as const;
  });
  form.append(element('button', '로그인'));
  root.replaceChildren(form);

  return new Promise((resolve) => {
    form.addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        const values: FieldValues = Object.fromEntries(inputs.map(([kind, input]) => [kind, input.value]));
        root.replaceChildren();
        resolve(values);
      },
      { once: true },
    );
  });
}
