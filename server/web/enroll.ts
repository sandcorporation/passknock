// 등록되지 않은 기기의 화면: 설치 코드로 등록하거나(서버가 OIDC 를 쓰면 로그인부터), 다른 휴대폰에 연결한다.
import { EnrollOptions, PROTOCOL_VERSION, type PhoneRegistration } from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';
import { element } from './form.ts';
import { inIphoneSafari } from './home-screen.ts';
import { joinAsPhone } from './pairing.ts';

const LOGIN_FAILURES: Record<string, string> = { denied: '허용되지 않은 사용자', failed: '로그인하지 못했습니다' };
const WRONG_CODE = '설치 코드가 틀립니다';

/** OIDC 가 있으면 429 는 코드가 막힌 것이고, 없으면 틀린 답이 잦다는 것뿐이다. */
function refusal(status: number, oidc: boolean): string {
  if (status === 403) return WRONG_CODE;
  if (status === 429) return oidc ? '설치 코드가 막혔습니다' : WRONG_CODE;
  return '등록하지 못했습니다';
}

function homeScreenHint(): HTMLElement[] {
  const standalone =
    (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (!inIphoneSafari({ userAgent: navigator.userAgent, standalone })) return [];
  return [element('p', '홈 화면에 추가한 뒤 그 앱에서 등록하세요')];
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
        notice.textContent = refusal(status, options.oidc);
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
