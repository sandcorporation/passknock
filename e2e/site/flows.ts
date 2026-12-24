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

const BOTH = 'form.querySelector("[name=username]").value && form.querySelector("[name=password]").value';

/** 꺼진 단추를 둔 로그인 화면. `onInput` 은 두 칸이 다 찼을 때 돈다. */
const disabledForm = (onInput: string, button = '<button disabled>로그인</button>') =>
  `${form('/enable/login', ID + PASSWORD, button)}
<script>
const form = document.querySelector('form');
const button = form.querySelector('button, [role=button]');
form.addEventListener('input', () => { if (${BOTH}) { ${onInput} } });
</script>`;

/** 서버에 물어본 뒤에야 `aria-disabled` 를 푸는 단추 */
const LATER = `${disabledForm(
  "fetch('/enable/check').then(() => button.setAttribute('aria-disabled', 'false'));",
  '<div role="button" aria-disabled="true">로그인</div>',
)}
<script>
button.addEventListener('click', () => { if (button.getAttribute('aria-disabled') === 'false') form.submit(); });
</script>`;

const NEWSLETTER = form('/news/subscribe', '<input type="email" name="email" placeholder="이메일">', '<button>구독</button>');

export interface Visit {
  host: string;
  path: string;
}

/** 사이트가 받아 주는 값 */
export type Account = typeof MARK;

export interface FlowState {
  sessions: Set<string>;
  /** 등록 도메인 → 그 호스트에서 받는 값. 없으면 `MARK` 다. */
  accounts: Map<string, Account>;
  /** 받은 POST. 값은 담지 않는다. */
  posts: Visit[];
  /** 호스트 → 붙들어 둔 `/late/check` 를 놓는 문 */
  gates: Map<string, Gate>;
}

interface Gate {
  opened: Promise<void>;
  open(): void;
}

function gateOf({ gates }: FlowState, host: string): Gate {
  let gate = gates.get(host);
  if (!gate) {
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    gates.set(host, (gate = { opened, open }));
  }
  return gate;
}

export function accountFor(state: FlowState, req: IncomingMessage): Account {
  const { hostname } = new URL(`http://${req.headers.host}`);
  return state.accounts.get(hostname.split('.').slice(-2).join('.')) ?? MARK;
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
  // `no-store` 면 옮겨 간 옛 문서가 버려진다. `kept.` 호스트의 화면은 뒤로 가기 캐시에 남을 수 있다.
  const cache: Record<string, string> = url.hostname.startsWith('kept.') ? {} : { 'cache-control': 'no-store' };
  const html = (body: string) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...cache }).end(page(body));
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
  const account = accountFor(state, req);
  const is = (name: keyof Account) => post?.get(name) === account[name];

  switch (url.pathname) {
    // 아이디 먼저 → 고칠 수 있는 아이디 칸이 남은 비밀번호 화면
    case '/keep/':
      return html(form('/keep/id', ID));
    case '/keep/id':
      return is('username') ? redirect('/keep/password') : redirect('/keep/');
    case '/keep/password':
      if (!post) return html(form('/keep/password', ID.replace('<input', `<input value="${account.username}"`) + PASSWORD));
      return is('username') && is('password') ? redirect('/keep/done') : redirect('/keep/password');
    case '/keep/done':
      return html('<h1>로그인됨</h1>');

    // 같은 화면인데 폼이 다른 출처로 보낸다.
    case '/away/':
      return html(form(`//away.${req.headers.host}/a/login`, ID + PASSWORD));

    // 아이디를 기억해 비밀번호만 묻는 화면. 틀리면 같은 화면이다.
    case '/pw/':
      if (!post) return html(form('/pw/', PASSWORD));
      return is('password') ? redirect('/pw/done') : redirect('/pw/');
    case '/pw/done':
      return html('<h1>로그인됨</h1>');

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
      if (jar.get('step') !== 'password' || code !== account.code) return redirect('/b/code');
      return redirect('/b/', `sb=${session()}`);
    }

    case '/c/':
      return html(SPA);
    case '/c/api/login':
      res.writeHead(is('username') && is('password') ? 200 : 401).end();
      return true;
    case '/c/api/code':
      res.writeHead(post?.get('otp') === account.code ? 200 : 401).end();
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

    case '/enable/':
      return html(disabledForm('button.disabled = false;'));
    case '/enable/later':
      return html(LATER);
    case '/enable/check':
      res.writeHead(204).end();
      return true;
    // 켜진 단추가 꺼진 단추보다 먼저다.
    case '/enable/two':
      return html(form('/enable/login', ID + PASSWORD, '<button disabled>보내기</button><button>로그인</button>'));
    case '/enable/login':
      return is('username') && is('password') ? redirect('/enable/done') : redirect('/enable/');
    case '/enable/done':
      return html('<h1>로그인됨</h1>');
    case '/stuck/':
      return html(disabledForm(''));
    // 단추가 켜지며 폼이 다른 출처로 보내게 바뀐다.
    case '/swap/':
      return html(disabledForm("form.action = '//other.' + location.host + '/enable/login'; button.disabled = false;"));
    // 단추를 누르기 전에 문서가 넘어간다.
    case '/leave/':
      return html(disabledForm("location.href = '/enable/done';"));

    // 로그인한 뒤 같은 주소에 뉴스레터 이메일 칸만 보인다.
    case '/news/':
      if (state.sessions.has(jar.get('news') ?? '')) return html(`<h1>로그인됨</h1>${NEWSLETTER}`);
      return html(form('/news/login', ID + PASSWORD, '<button>로그인</button>'));
    case '/news/login':
      return is('username') && is('password') ? redirect('/news/', `news=${session()}`) : redirect('/news/');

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
    // 칸 없는 화면이 load 뒤 서버의 답을 받고 스크립트로 옮긴다. 답은 `/late/go` 가 올 때까지 붙든다.
    case '/late/': {
      const to = JSON.stringify(url.searchParams.get('to') ?? '/a/');
      return html(`<p>이동 중</p>
<script>addEventListener('load', () => fetch('/late/check').then(() => { location.href = ${to}; }));</script>`);
    }
    case '/late/check':
      await gateOf(state, url.host).opened;
      res.writeHead(204).end();
      return true;
    case '/late/go':
      gateOf(state, url.host).open();
      res.writeHead(204).end();
      return true;
    // 이동이 끝난 문서가 IP 주소다.
    case '/toip/':
      return redirect(`http://127.0.0.1:${url.port}/a/`);
    default:
      return false;
  }
}
