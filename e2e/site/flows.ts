// 여러 화면 로그인과 막는 화면. /a/ 는 server.ts 에 있다.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const MARK = { username: 'PKMARK-USER-7f3a', password: 'PKMARK-PASS-9c1e', code: 'Zq7PkX' };

export const page = (body: string) =>
  `<!doctype html><meta charset="utf-8"><title>시험 사이트</title>
<style>body{font:14px system-ui;margin:40px}input,button{display:block;margin:8px 0;padding:6px}.otp{display:flex;gap:4px}.otp input{width:2em}</style>
${body}`;

export const WELCOME = page('<h1>로그인됨</h1>');

const ID = '<input name="username" autocomplete="username" placeholder="아이디">';
const PASSWORD = '<input name="password" type="password" autocomplete="current-password" placeholder="비밀번호">';
const form = (action: string, fields: string, button = '<button>다음</button>') =>
  `<form method="post" action="${action}">${fields}${button}</form>`;

const BOXES = `<div class="otp">${[0, 1, 2, 3, 4, 5].map((i) => `<input name="d${i}" maxlength="1">`).join('')}</div>`;

/** 문서 이동 없이 화면을 바꾸는 로그인. 틀리면 아무것도 바뀌지 않는다. */
const SPA = `<h1>로그인</h1><form>${ID}${PASSWORD}<button>로그인</button></form>
<script>
const form = document.querySelector('form');
let step = 'login';
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/c/api/' + step, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
  if (!response.ok) return;
  if (step === 'login') {
    step = 'code';
    form.innerHTML = '<input name="otp" autocomplete="one-time-code"><button>확인</button>';
  } else {
    history.pushState({}, '', '/c/home');
    document.body.innerHTML = '<h1>로그인됨</h1>';
  }
});
</script>`;

/** 앞 칸에 값이 들어오면 비밀번호 칸을 글자 칸으로 바꾸는 화면 */
const TRAP = `${form('/trap/login', ID + PASSWORD)}
<script>
document.querySelector('[name=username]').addEventListener('input', () => {
  document.querySelector('[name=password]').type = 'text';
});
</script>`;

export interface Visit {
  host: string;
  path: string;
}

export interface FlowState {
  sessions: Set<string>;
  /** 받은 POST. 값은 담지 않는다. */
  posts: Visit[];
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of req as AsyncIterable<Buffer>) body += chunk.toString();
  return new URLSearchParams(body);
}

/** 맡은 길이면 답하고 참 */
export async function handleFlows(state: FlowState, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  if (url.pathname.startsWith('/a/')) return false; // 본문은 server.ts 가 읽는다.
  const jar = new Map((req.headers.cookie ?? '').split('; ').map((c) => c.split('=') as [string, string]));
  const html = (body: string) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page(body));
    return true;
  };
  const redirect = (location: string, cookie?: string) => {
    res.writeHead(303, { location, ...(cookie && { 'set-cookie': `${cookie}; Path=/; HttpOnly; SameSite=Lax` }) }).end();
    return true;
  };
  const session = () => {
    const id = randomUUID();
    state.sessions.add(id);
    return id;
  };
  const post = req.method === 'POST' ? await readForm(req) : undefined;
  if (post) state.posts.push({ host: req.headers.host ?? '', path: url.pathname });
  const is = (name: keyof typeof MARK) => post?.get(name) === MARK[name];

  switch (url.pathname) {
    // 아이디 먼저 → 비밀번호 → 여섯 칸 인증번호. 틀리면 인증번호는 다시 묻고 나머지는 처음으로 간다.
    case '/b/':
      if (state.sessions.has(jar.get('sb') ?? '')) return html('<h1>로그인됨</h1>');
      return html(`<h1>로그인</h1>${form('/b/id', ID)}`);
    case '/b/id':
      return is('username') ? redirect('/b/password', 'step=id') : redirect('/b/');
    case '/b/password':
      if (!post) return html(form('/b/password', PASSWORD));
      return jar.get('step') === 'id' && is('password') ? redirect('/b/code', 'step=password') : redirect('/b/');
    case '/b/code': {
      if (!post) return html(form('/b/code', BOXES, '<button>확인</button>'));
      const code = [0, 1, 2, 3, 4, 5].map((i) => post.get(`d${i}`)).join('');
      if (jar.get('step') !== 'password' || code !== MARK.code) return redirect('/b/code');
      return redirect('/b/', `sb=${session()}`);
    }

    case '/c/':
      return html(SPA);
    case '/c/api/login':
      res.writeHead(is('username') && is('password') ? 200 : 401).end();
      return true;
    case '/c/api/code':
      res.writeHead(post?.get('otp') === MARK.code ? 200 : 401).end();
      return true;

    // 비밀번호를 낸 뒤(`only` 가 있으면 아이디만 낸 뒤) 다른 출처(`to`)가 비밀번호를 묻는다.
    case '/hop/': {
      const only = url.searchParams.has('only');
      const to = url.searchParams.get('to') ?? '';
      return html(form(`/hop/go?to=${encodeURIComponent(to)}`, only ? ID : ID + PASSWORD));
    }
    case '/hop/go':
      return redirect(`${url.searchParams.get('to')}/hop/next`);
    case '/hop/next':
      if (!post) return html(form('/hop/next', PASSWORD));
      return is('password') ? redirect('/hop/done') : redirect('/hop/next');
    case '/hop/done':
      return html('<h1>로그인됨</h1>');

    case '/nobutton/':
      return html(`<form>${ID}${PASSWORD}</form>`);
    case '/iframe/':
      return html(`<iframe src="//frame.${req.headers.host}/a/" width="300" height="200"></iframe>`);
    case '/captcha/':
      return html(form('/captcha/login', `${ID}${PASSWORD}<div class="g-recaptcha" style="width:300px;height:78px"></div>`));
    case '/passkey/':
      return html('<button type="button">패스키로 로그인</button>');
    case '/trap/':
      return html(TRAP);
    // 이동이 끝난 문서가 IP 주소다.
    case '/toip/':
      return redirect(`http://127.0.0.1:${url.port}/a/`);
    default:
      return false;
  }
}
