// 등록되지 않은 기기의 화면: 로그인하고 설치 코드로 이 기기를 등록한다.
import { PROTOCOL_VERSION, type PhoneRegistration } from '@passknock/protocol';
import { element } from './form.ts';

const LOGIN_FAILURES: Record<string, string> = { denied: '허용되지 않은 사용자', failed: '로그인하지 못했습니다' };
const REFUSALS: Record<number, string> = { 403: '설치 코드가 틀립니다', 429: '설치 코드가 막혔습니다' };

function showLogin(root: HTMLElement): void {
  const button = element('button', '로그인');
  button.addEventListener('click', () => location.assign('/auth/login'));
  root.replaceChildren(button);
}

/** 등록하면 참. 로그인해야 하면 로그인 단추를 두고 거짓. */
export async function enroll(root: HTMLElement, notice: HTMLElement, publicKey: string): Promise<boolean> {
  const failure = LOGIN_FAILURES[new URLSearchParams(location.search).get('login') ?? ''];
  if (failure) history.replaceState(null, '', '/');
  if (!(await fetch('/auth/session')).ok) {
    showLogin(root);
    if (failure) notice.textContent = failure;
    return false;
  }

  const form = element('form');
  form.autocomplete = 'off';
  const caption = element('label', '설치 코드');
  const input = element('input');
  Object.assign(input, { id: 'install-code', name: 'code', required: true, maxLength: 64 });
  input.setAttribute('autocapitalize', 'characters');
  caption.htmlFor = input.id;
  const button = element('button', '등록');
  form.append(caption, input, button);
  root.replaceChildren(form);

  return new Promise((resolve) => {
    const submit = async () => {
      const registration: PhoneRegistration = { v: PROTOCOL_VERSION, code: input.value, publicKey };
      const { status } = await fetch('/auth/phone', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(registration),
      });
      if (status === 204) {
        notice.textContent = '';
        root.replaceChildren();
        resolve(true);
      } else if (status === 401) {
        showLogin(root);
        resolve(false);
      } else {
        notice.textContent = REFUSALS[status] ?? '등록하지 못했습니다';
      }
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      button.disabled = true;
      submit()
        .catch(() => (notice.textContent = '서버에 연결할 수 없습니다'))
        .finally(() => (button.disabled = false));
    });
  });
}
