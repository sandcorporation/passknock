// 등록되지 않은 기기의 화면: 설치 코드로 등록하거나(서버가 OIDC 를 쓰면 로그인부터), 다른 휴대폰에 연결한다.
import { EnrollOptions, PROTOCOL_VERSION, type PhoneRegistration } from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';
import { element } from './form.ts';
import { inIphoneBrowser } from './home-screen.ts';
import { joinAsPhone } from './pairing.ts';
import { t } from './texts.ts';

const LOGIN_FAILURES: Record<string, string> = t.loginFailures;

/** OIDC 가 있으면 429 는 코드가 막힌 것이고, 없으면 틀린 답이 잦다는 것뿐이다. */
function refusal(status: number, oidc: boolean): string {
  if (status === 403) return t.wrongCode;
  if (status === 429) return oidc ? t.codeBlocked : t.wrongCode;
  return t.notRegistered;
}

function homeScreenHint(): HTMLElement[] {
  const standalone =
    (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (!inIphoneBrowser({ userAgent: navigator.userAgent, standalone })) return [];
  return [element('p', t.addToHomeScreen)];
}

/** 등록을 마치면 풀린다. 로그인하러 가면 이 화면은 버려진다. */
export async function enroll(root: HTMLElement, notice: HTMLElement, key: DeviceKey): Promise<void> {
  const failure = LOGIN_FAILURES[new URLSearchParams(location.search).get('login') ?? ''];
  if (failure) history.replaceState(null, '', '/');
  const options = EnrollOptions.parse(await (await fetch('/auth/options')).json());
  let loggedIn = options.oidc && (await fetch('/auth/session')).ok;
  if (failure) notice.textContent = failure;

  return new Promise((resolve) => {
    const registered = () => {
      notice.textContent = '';
      root.replaceChildren();
      resolve();
    };

    const connect = () => {
      const button = element('button', t.connectOtherPhone);
      button.type = 'button';
      button.className = 'secondary';
      button.addEventListener('click', () => {
        joinAsPhone(root, notice, key)
          .then((joined) => (joined ? registered() : show()))
          .catch(() => {
            notice.textContent = t.cannotConnect;
            show();
          });
      });
      return button;
    };

    const installForm = () => {
      const form = element('form');
      form.autocomplete = 'off';
      const caption = element('label', t.installCode);
      const input = element('input');
      Object.assign(input, { id: 'install-code', name: 'code', required: true, maxLength: 64 });
      input.setAttribute('autocapitalize', 'characters');
      caption.htmlFor = input.id;
      const button = element('button', t.register);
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
        notice.textContent = refusal(status, options.oidc);
      };
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        button.disabled = true;
        submit()
          .catch(() => (notice.textContent = t.unreachable))
          .finally(() => (button.disabled = false));
      });
      return form;
    };

    const loginButton = () => {
      const button = element('button', t.logIn);
      button.addEventListener('click', () => location.assign('/auth/login'));
      return button;
    };

    /** OIDC 면 로그인 단추나 코드 칸, 아니면 살아 있는 코드가 있을 때만 코드 칸 */
    function entry(): HTMLElement[] {
      if (options.oidc) return [loggedIn ? installForm() : loginButton()];
      return options.installCode ? [installForm()] : [];
    }

    function show() {
      root.replaceChildren(...homeScreenHint(), ...entry(), connect());
    }

    show();
  });
}
