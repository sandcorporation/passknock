// 웹 스토어 그림을 `docs/store/images/` 에 다시 찍는다(`pnpm store:shots`). 시험이 아니다.
// 서버·확장·시험용 로그인 사이트를 띄우고, 앞에 TLS 중계를 두어 `example.com` 주소로 보이게 한다.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as forward, type IncomingMessage } from 'node:http';
import { createServer } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type Browser, type Page } from '@playwright/test';
import { textsFor } from '@passknock/protocol/texts';
import { openSettings, registerPhone } from './devices.ts';
import { connectAgent, createToken } from './fixtures.ts';
import { startServer } from './server-process.ts';
import { startSite } from './site/server.ts';

const EXTENSION = fileURLToPath(new URL('../extension/dist', import.meta.url));
const ICON = new URL('../extension/icons/128.png', import.meta.url);
const OUTPUT = fileURLToPath(new URL('../docs/store/images/', import.meta.url));

const SERVER_HOST = 'passknock.example.com';
const SERVER_URL = `https://${SERVER_HOST}`;
const LOGIN_URL = 'https://login.example.com/a/';
const ACCOUNT = { username: 'user@example.com', password: 'example-password', code: '000000' };
const AGENT = 'ai-agent';

const LANGUAGES = [
  {
    name: 'en',
    locale: 'en-US',
    titles: ['Pair once: match the number', 'Type the login on your phone', 'Signed in, and your phone keeps a history'],
    /** 시험용 사이트의 글 */
    site: { '시험 사이트': 'Example site', 로그인됨: 'Signed in', 로그인: 'Sign in', 아이디: 'Username', 비밀번호: 'Password' },
  },
  {
    name: 'ko',
    locale: 'ko-KR',
    titles: ['처음 한 번 페어링: 번호 맞추기', '로그인 값은 휴대폰에서 입력', '로그인이 끝나면 휴대폰에 기록'],
    site: { '시험 사이트': '예시 사이트' },
  },
] as const;

type Language = (typeof LANGUAGES)[number];

/** 시험용 사이트의 내용을 가운데에 놓고 칸을 넓힌다. */
const SITE_STYLE = `<style>
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center}
h1{margin:0 0 12px}
form{width:280px}
input,button{box-sizing:border-box;width:100%;padding:10px;font-size:15px}
</style>`;

/** 화면을 찍는 크기와, 1280×800 그림에 놓는 크기 */
interface Panel {
  width: number;
  height: number;
  scale: number;
}
const SETTINGS: Panel = { width: 520, height: 640, scale: 1 };
const SITE: Panel = { width: 400, height: 300, scale: 1.55 };
const PHONE: Panel = { width: 360, height: 640, scale: 1 };

interface Shot {
  image: Buffer;
  panel: Panel;
  kind: 'window' | 'phone';
}

async function shoot(page: Page, panel: Panel): Promise<Shot> {
  // 누른 단추의 초점 테두리를 남기지 않는다.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const image = await page.screenshot({ animations: 'disabled' });
  return { image, panel, kind: panel === PHONE ? 'phone' : 'window' };
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

/** PNG 머리의 색 유형 2 는 투명 채널이 없는 RGB 다. */
async function save(page: Page, file: string, width: number, height: number): Promise<void> {
  const png = await page.screenshot();
  const found = [png.readUInt32BE(16), png.readUInt32BE(20), png[25]];
  if (found.join() !== [width, height, 2].join()) throw new Error(`${file}: ${found.join()}`);
  await writeFile(join(OUTPUT, file), png);
  console.log(`docs/store/images/${file} ${width}x${height}`);
}

async function compose(browser: Browser, file: string, lang: string, title: string, shots: Shot[]): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const panels = shots.map(
    ({ image, panel, kind }) =>
      `<img class="${kind}" width="${panel.width * panel.scale}" height="${panel.height * panel.scale}" src="${dataUrl(image)}">`,
  );
  await page.setContent(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>
body{margin:0;width:1280px;height:800px;display:flex;flex-direction:column;align-items:center;background:linear-gradient(160deg,#1f4fd1,#0c1430);font:16px system-ui,sans-serif}
h1{margin:0;height:104px;line-height:104px;color:#fff;font-size:38px;white-space:nowrap}
div{flex:1;display:flex;align-items:center;gap:56px;padding-bottom:16px}
img{display:block;background:#fff;box-shadow:0 16px 40px rgb(0 0 0 / .4)}
.window{border-radius:14px}
.phone{border:10px solid #05070d;border-radius:36px}
</style><h1>${title}</h1><div>${panels.join('')}</div>`);
  await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
  await save(page, file, 1280, 800);
  await page.close();
}

async function promo(browser: Browser): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 440, height: 280 } });
  await page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8"><style>
body{margin:0;width:440px;height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:linear-gradient(160deg,#1f4fd1,#0c1430);color:#fff;font:19px system-ui,sans-serif}
img{width:96px;height:96px}
strong{font-size:44px;line-height:1.1}
</style><img src="${dataUrl(await readFile(ICON))}"><strong>passknock</strong><span>AI agent logins, typed on your phone</span>`);
  await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
  await save(page, 'promo-small-440x280.png', 440, 280);
  await page.close();
}

/** `*.example.com` 의 TLS 를 끝내고 passknock 서버나 로그인 사이트로 넘긴다. 사이트의 글은 `texts` 대로 바꾸고 `SITE_STYLE` 을 더한다. */
async function startProxy(directory: string, serverPort: number, sitePort: number, texts: Record<string, string>) {
  const [keyFile, certFile] = [join(directory, 'key.pem'), join(directory, 'cert.pem')];
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=example.com'],
      ...['-addext', 'subjectAltName=DNS:*.example.com', '-keyout', keyFile, '-out', certFile],
    ],
    { stdio: 'ignore' },
  );
  const cert = await readFile(certFile);
  const portOf = (req: IncomingMessage) => (req.headers.host === SERVER_HOST ? serverPort : sitePort);
  const translated = new RegExp(Object.keys(texts).join('|'), 'g');
  const sockets = new Set<Duplex>();

  const proxy = createServer({ key: await readFile(keyFile), cert }, (req, res) => {
    const port = portOf(req);
    const upstream = forward({ host: 'localhost', port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      if (port !== sitePort || !answer.headers['content-type']?.startsWith('text/html')) {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      answer.on('data', (chunk: Buffer) => chunks.push(chunk));
      answer.on('end', () => {
        const body = Buffer.concat(chunks).toString().replace(translated, (found) => texts[found]!);
        res.writeHead(answer.statusCode!, answer.headers).end(body + SITE_STYLE);
      });
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  proxy.on('upgrade', (req, socket, head) => {
    const upstream = connect(portOf(req), 'localhost', () => {
      const headers = req.rawHeaders.flatMap((name, i) => (i % 2 ? [] : [`${name}: ${req.rawHeaders[i + 1]}`]));
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    for (const end of [socket, upstream]) {
      sockets.add(end);
      end.on('error', () => end.destroy());
      end.on('close', () => {
        socket.destroy();
        upstream.destroy();
      });
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');

  const spki = createPublicKey(cert).export({ type: 'spki', format: 'der' });
  return {
    /** 크롬이 예시 주소를 이 중계로 풀고 그 인증서를 믿게 한다. */
    args: [
      `--host-resolver-rules=MAP *.example.com 127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      `--ignore-certificate-errors-spki-list=${createHash('sha256').update(spki).digest('base64')}`,
      '--no-proxy-server',
    ],
    async close() {
      const closed = once(proxy, 'close');
      proxy.close();
      proxy.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

async function record(browser: Browser, { name, locale, titles, site: siteTexts }: Language): Promise<void> {
  const texts = textsFor(locale);
  const directory = await mkdtemp(join(tmpdir(), 'passknock-shots-'));
  const closers: (() => unknown)[] = [() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })];
  try {
    const site = await startSite();
    closers.push(() => site.close());
    site.accounts.set('example.com', ACCOUNT);
    const server = await startServer(join(directory, 'passknock.db'), {
      PASSKNOCK_PUBLIC_URL: SERVER_URL,
      PASSKNOCK_OIDC_ISSUER: '',
      PASSKNOCK_OIDC_CLIENT_ID: '',
      PASSKNOCK_OIDC_CLIENT_SECRET: '',
      PASSKNOCK_ALLOWED_USERS: '',
    });
    closers.push(() => server.stop());
    const port = (url: string) => Number(new URL(url).port);
    const proxy = await startProxy(directory, port(server.url), port(site.origin('localhost')), siteTexts);
    closers.push(() => proxy.close());

    const screen = { locale, deviceScaleFactor: 2, colorScheme: 'light' as const };
    const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
      ...screen,
      channel: 'chromium',
      args: [...proxy.args, `--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
    });
    closers.push(() => context.close());
    const phoneBrowser = await chromium.launch({ channel: 'chromium', args: proxy.args });
    closers.push(() => phoneBrowser.close());
    const extension = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const phone = await (
      await phoneBrowser.newContext({ ...screen, viewport: PHONE, isMobile: true, hasTouch: true })
    ).newPage();

    const installCode = /(?:설치 코드|Install code): (\S+)/.exec(server.logs.join('\n'))![1]!;
    await registerPhone(phone, SERVER_URL, installCode, false, texts);

    // ① 페어링: 두 화면의 번호
    const settings = await context.newPage();
    await settings.setViewportSize(SETTINGS);
    await openSettings(extension, settings);
    await settings.getByLabel(texts.html.serverAddress).fill(SERVER_URL);
    await settings.getByRole('button', { name: texts.html.pair }).click();
    await phone.getByRole('button', { name: texts.checkNumber }).click();
    const code = phone.locator('#pairing .code');
    await expect(code).toHaveText(/^\d{3} \d{3}$/);
    const same = settings.getByRole('button', { name: texts.html.same, exact: true });
    await expect(settings.getByText(await code.innerText())).toBeVisible();
    await expect(same).toBeVisible();
    await compose(browser, `screenshot-${name}-1-pairing.png`, name, titles[0], [
      await shoot(settings, SETTINGS),
      await shoot(phone, PHONE),
    ]);
    await same.click();
    await phone.getByRole('button', { name: texts.approve }).click();
    await expect(settings.getByText(texts.paired(SERVER_URL))).toBeVisible();
    await server.logged('extension connected');
    await settings.close();
    // 페어링 끝 알림이 다음 화면에 남지 않게 다시 연다.
    await phone.reload();

    // ② AI 탭의 로그인 화면과 휴대폰 입력
    const token = await createToken(phone, AGENT, texts);
    const agent = await connectAgent(server.url, token);
    closers.push(() => agent.close());
    const aiTab = await context.newPage();
    await aiTab.setViewportSize(SITE);
    await aiTab.goto(LOGIN_URL);
    await expect(aiTab.getByRole('button')).toBeVisible();
    const opened = context.waitForEvent('page');
    const requested = await agent.callTool({ name: 'request_login', arguments: { url: LOGIN_URL } });
    const { id } = requested.structuredContent as { id: string };
    const dedicated = await opened;
    const closed = dedicated.waitForEvent('close');
    await phone.getByRole('button', { name: texts.confirmAddress }).click();
    await phone.getByLabel(texts.fields.username).fill(ACCOUNT.username);
    await phone.getByLabel(texts.fields.password).fill(ACCOUNT.password);
    await compose(browser, `screenshot-${name}-2-login.png`, name, titles[1], [
      await shoot(aiTab, SITE),
      await shoot(phone, PHONE),
    ]);

    // ③ 로그인된 AI 탭과 휴대폰의 기록
    await phone.getByRole('button', { name: texts.logIn }).click();
    await agent.callTool({ name: 'wait_login', arguments: { id } });
    await closed;
    await aiTab.reload();
    await expect(aiTab.getByRole('button')).toHaveCount(0);
    await phone.getByRole('button', { name: texts.html.history }).click();
    await expect(phone.getByRole('listitem').filter({ hasText: `${AGENT} · ${texts.status.submitted}` })).toHaveCount(1);
    await compose(browser, `screenshot-${name}-3-history.png`, name, titles[2], [
      await shoot(aiTab, SITE),
      await shoot(phone, PHONE),
    ]);
  } finally {
    for (const close of closers.reverse()) await close();
  }
}

await mkdir(OUTPUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium' });
try {
  for (const language of LANGUAGES) await record(browser, language);
  await promo(browser);
} finally {
  await browser.close();
}
