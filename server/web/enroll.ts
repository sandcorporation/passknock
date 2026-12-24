// 등록되지 않은 기기의 화면: 로그인하고 설치 코드로 등록하거나, 다른 휴대폰에 연결한다.
import { PROTOCOL_VERSION, type PhoneRegistration } from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';
import { element } from './form.ts';
import { joinAsPhone } from './pairing.ts';

const LOGIN_FAILURES: Record<string, string> = { denied: '허용되지 않은 사용자', failed: '로그인하지 못했습니다' };
const REFUSALS: Record<number, string> = { 403: '설치 코드가 틀립니다', 429: '설치 코드가 막혔습니다' };

/** 등록을 마치면 풀린다. 로그인하러 가면 이 화면은 버려진다. */
export async function enroll(root: HTMLElement, notice: HTMLElement, key: DeviceKey): Promise<void> {
  const failure = LOGIN_FAILURES[new URLSearchParams(location.search).get('login') ?? ''];
  if (failure) history.replaceState(null, '', '/');
  let loggedIn = (await fetch('/auth/session')).ok;
  if (failure) notice.textContent = failure;

  return new Promise((resolve) => {
    const registered = () => {
      notice.textContent = '';
      root.replaceChildren();
      resolve();
    };

    const connect = () => {
      const button = element('button', '다른 휴대폰에 연결');
      button.type = 'button';
      button.className = 'secondary';
      button.addEventListener('click', () => {
        joinAsPhone(root, notice, key)
          .then((joined) => (joined ? registered() : show()))
          .catch(() => {
            notice.textContent = '연결하지 못했습니다';
            show();
          });
      });
      return button;
    };

    const installForm = () => {
      const form = element('form');
      form.autocomplete = 'off';
      const caption = element('label', '설치 코드');
      const input = element('input');
      Object.assign(input, { id: 'install-code', name: 'code', required: true, maxLength: 64 });
      input.setAttribute('autocapitalize', 'characters');
      caption.htmlFor = input.id;
      const button = element('button', '등록');
      form.append(caption, input, button);

      const submit = async () => {
        const registration: PhoneRegistration = { v: PROTOCOL_VERSION, code: input.value, publicKey: key.publicKey };
        const { status } = await fetch('/auth/phone', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(registration),
        });
        if (status === 204) return registered();
        if (status === 401) {
          loggedIn = false;
          return show();
        }
        notice.textContent = REFUSALS[status] ?? '등록하지 못했습니다';
      };
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        button.disabled = true;
        submit()
          .catch(() => (notice.textContent = '서버에 연결할 수 없습니다'))
          .finally(() => (button.disabled = false));
      });
      return form;
    };

    const loginButton = () => {
      const button = element('button', '로그인');
      button.addEventListener('click', () => location.assign('/auth/login'));
      return button;
    };

    function show() {
      root.replaceChildren(loggedIn ? installForm() : loginButton(), connect());
    }

    show();
  });
}
