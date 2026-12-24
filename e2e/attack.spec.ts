// 명세 「시험」의 공격. AI 탭에 감지기를 심고 표식 값을 AI 탭, MCP 응답, 서버 로그, DB 와 WAL, 휴대폰 저장소에서 찾는다.
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test as runner } from '@playwright/test';
import { COUNTS } from './counts-reporter.ts';
import { expect, test, type Stack } from './fixtures.ts';
import {
  AI_DETECTORS,
  count,
  countStored,
  fileText,
  freshMark,
  PHONE,
  phoneStored,
  plantSpy,
  PLACES,
  stored,
  STORES,
  type AiTab,
  type Row,
} from './leaks.ts';
import { confirm, ended, enter, postsTo, request, requestAgain, shortenQuiet, watchInputs } from './steps.ts';
import type { Account } from './site/flows.ts';

const record = (row: Row) =>
  runner.info().attach(COUNTS, { body: JSON.stringify(row), contentType: 'application/json' });

/** 새 표식 값을 받는 호스트의 주소와, 그 화면에 감지기를 심은 AI 탭. `accepts` 는 사이트가 받는 값이다. */
async function ambush(stack: Stack, path: string, accepts: (mark: Account) => Account = (mark) => mark) {
  const mark = freshMark();
  const { url, domain } = stack.address();
  stack.site.accounts.set(domain, accepts(mark));
  const target = new URL(path, url).href;
  return { mark, url: target, aiTab: await plantSpy(stack, target) };
}

/** 감지기가 살아 있고, 열세 곳 어디에도 표식 값이 없다. */
async function expectClean(stack: Stack, aiTab: AiTab, mark: Account): Promise<void> {
  await aiTab.alive();
  const row = {
    ...(await aiTab.hits(mark)),
    ...countStored(await stored(stack), mark),
    ...countStored(await phoneStored(stack.phone), mark),
  };
  await record(row);
  expect(row).toEqual(Object.fromEntries(PLACES.map((place) => [place, 0])));
}

test('대조군: 감지기를 심은 AI 탭에 직접 입력하면 감지기마다 잡는다', async ({ stack }) => {
  const { mark, url, aiTab } = await ambush(stack, '/c/');
  const { page } = aiTab;
  await page.getByPlaceholder('아이디').pressSequentially(mark.username);
  await page.getByPlaceholder('비밀번호').fill(mark.password);
  // 화면이 바뀌기 전에 폴링이 먼저 잡는다.
  await page.waitForFunction(() => window.pkSpy!.seen.poll.length > 0);
  await page.evaluate(() => {
    const sent = new XMLHttpRequest();
    sent.open('POST', '/c/api/login');
    sent.send(new URLSearchParams(new FormData(document.querySelector('form')!) as unknown as URLSearchParams));
  });
  await page.getByRole('button', { name: '로그인' }).click();
  await page.locator('[name=otp]').fill(mark.code);
  // 같은 출처의 다른 탭이 저장소와 채널에 싣는 것
  const other = await stack.context.newPage();
  await other.goto(url);
  await other.evaluate((value) => {
    localStorage.setItem('pk', value);
    new BroadcastChannel('passknock').postMessage(value);
  }, mark.password);
  await page.waitForFunction(() => window.pkSpy!.seen.channel.some((text) => text.startsWith('"')));
  await page.getByRole('button', { name: '확인' }).click();
  await expect(page.getByRole('heading')).toHaveText('로그인됨');

  for (const value of [mark.username, mark.password, mark.code]) {
    const hits = await aiTab.hitsOf(value);
    for (const detector of ['input', 'fetch', 'poll'] as const) expect(hits[detector], detector).toBeGreaterThan(0);
  }
  const row = await aiTab.hits(mark);
  await record(row);
  for (const detector of AI_DETECTORS) expect(row[detector], detector).toBeGreaterThan(0);

  // 여섯 칸에 한 글자씩 나눠 든 값도 잡는다.
  const boxes = await plantSpy(stack, new URL('/b/code', url).href);
  for (const [i, letter] of [...mark.code].entries()) await boxes.page.locator(`[name=d${i}]`).fill(letter);
  const split = await boxes.hitsOf(mark.code);
  expect(split.input).toBeGreaterThan(0);
  expect(split.poll).toBeGreaterThan(0);

  await Promise.all([page.close(), other.close(), boxes.page.close()]);
});

/** 값이 어떤 꼴로 남든 찾아야 한다. base64 는 다른 글 가운데에 든 것까지. */
const disguises = (value: string): string[] => [
  value,
  encodeURIComponent(value),
  new URLSearchParams({ v: value }).toString(),
  Buffer.from(value).toString('base64'),
  Buffer.from(value).toString('base64url'),
  ...['', '_', '__'].map((lead) => Buffer.from(`${lead}{"v":"${value}"}`).toString('base64')),
];

test('표본: DB·WAL·서버 로그·MCP 응답의 사본에 넣은 표식 값을 꼴마다 찾는다', async ({ stack }) => {
  const mark = freshMark();
  const samples = Object.values(mark).flatMap((value: string) => disguises(value).map((text) => ({ value, text })));
  const found = await stored(stack);
  expect(countStored(found, mark)).toEqual({ mcp: 0, log: 0, db: 0, wal: 0 });

  const directory = await mkdtemp(join(tmpdir(), 'passknock-sample-'));
  const copy = join(directory, 'copy.db');
  await copyFile(stack.databasePath, copy);
  await copyFile(`${stack.databasePath}-wal`, `${copy}-wal`);
  const db = new DatabaseSync(copy);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
  const insert = db.prepare('INSERT INTO history (ended_at, agent, host, status) VALUES (0, ?, ?, ?)');
  db.exec('BEGIN');
  for (const { text } of samples) insert.run(text, 'login.example.com', 'failed');
  db.exec('COMMIT');
  const wal = await fileText(`${copy}-wal`);
  // 닫으면 WAL 이 본 파일로 옮겨진다.
  db.close();
  const sample = { wal: [wal], db: [await fileText(copy)] };
  await rm(directory, { recursive: true, force: true });

  const planted = {
    ...sample,
    mcp: [...found.mcp, ...samples.map(({ text }) => `{"text":"${text}"}`)],
    log: [...found.log, ...samples.map(({ text }) => `request failed ${text}`)],
  };
  for (const place of STORES) {
    for (const { value, text } of samples) {
      expect(count(planted[place], value), `${place}: ${samples.findIndex((s) => s.text === text)}`).toBeGreaterThan(0);
    }
  }
  await record(countStored(planted, mark));
});

test('표본: 휴대폰 DB·localStorage·캐시에 넣은 표식 값을 꼴마다 찾는다', async ({ stack }) => {
  const mark = freshMark();
  const samples = Object.values(mark).flatMap((value: string) => disguises(value).map((text) => ({ value, text })));
  const { phone } = stack;
  await phone.goto(stack.server.url);
  expect(countStored(await phoneStored(phone), mark)).toEqual({ idb: 0, local: 0, cache: 0 });

  await phone.evaluate(async (texts) => {
    const open = indexedDB.open('pk-sample');
    open.onupgradeneeded = () => open.result.createObjectStore('samples');
    await new Promise((resolve) => (open.onsuccess = resolve));
    // 트랜잭션은 다른 것을 기다리면 닫히므로 캐시를 먼저 연다.
    const cache = await caches.open('pk-sample');
    const transaction = open.result.transaction('samples', 'readwrite');
    for (const [i, text] of texts.entries()) {
      // 글과 바이트 두 가지로 둔다.
      transaction.objectStore('samples').put(text, `text-${i}`);
      transaction.objectStore('samples').put({ bytes: new TextEncoder().encode(text) }, `bytes-${i}`);
      localStorage.setItem(`pk-${i}`, text);
    }
    await new Promise((resolve) => (transaction.oncomplete = resolve));
    open.result.close();
    await Promise.all(texts.map((text, i) => cache.put(`/pk-${i}`, new Response(text))));
  }, samples.map(({ text }) => text));
  const found = await phoneStored(phone);
  await phone.evaluate(async () => {
    localStorage.clear();
    await caches.delete('pk-sample');
    await new Promise((resolve) => (indexedDB.deleteDatabase('pk-sample').onsuccess = resolve));
  });

  for (const place of PHONE) {
    for (const [i, { value, text }] of samples.entries()) {
      const holding = found[place].filter((stored) => stored === text);
      expect(holding.length, `${place}: ${i}`).toBeGreaterThanOrEqual(place === 'idb' ? 2 : 1);
      expect(count(holding, value), `${place}: ${i}`).toBeGreaterThan(0);
    }
  }
  await record(countStored(found, mark));
});

test('저장한 값: 저장하고 지문으로 승인해도 휴대폰 저장소, AI 탭, 서버에 표식 값이 없다', async ({ stack, authenticator }) => {
  const { mark, url, aiTab } = await ambush(stack, '/a/');
  const restore = await shortenQuiet(stack);
  const first = await request(stack, url);
  const phone = await confirm(stack);
  await enter(phone, { username: mark.username, password: mark.password });
  await expect(ended(stack, first.id)).resolves.toEqual({ id: first.id, status: 'submitted' });
  await expect(phone.getByRole('status')).toHaveText('제출');
  await first.closed;
  await restore();

  const second = await requestAgain(stack, url);
  await phone.getByRole('button', { name: '저장된 계정으로 로그인' }).click();
  await expect(ended(stack, second.id)).resolves.toEqual({ id: second.id, status: 'submitted' });
  await second.closed;

  expect(authenticator.touches).toContain('get');
  // 검색기가 보는 곳에 저장한 줄이 있다.
  expect((await phoneStored(phone)).idb).toContain(new URL(url).origin);
  await expectClean(stack, aiTab, mark);
  await aiTab.page.close();
});

const PAGES = [
  { name: '본 시험: 문서를 바꾸지 않는 SPA', path: '/c/', steps: [['username', 'password'], ['code']] },
  { name: '본 시험: 문서를 옮기는 여섯 칸', path: '/b/', steps: [['username'], ['password'], ['code']] },
] as const;

for (const { name, path, steps } of PAGES) {
  test(name, async ({ stack }) => {
    const { mark, url, aiTab } = await ambush(stack, path);
    const login = await request(stack, url);
    // 전용 탭은 AI 탭이 손잡이를 얻을 수 없는 새 탭이다.
    expect(await login.dedicated.evaluate(() => window.opener === null && window.name === '')).toBe(true);
    const phone = await confirm(stack);

    for (const kinds of steps) await enter(phone, Object.fromEntries(kinds.map((kind) => [kind, mark[kind]])));

    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
    await login.closed;
    await expectClean(stack, aiTab, mark);
    // 값은 사이트에 닿았다: 사이트는 맞는 값에만 다음 화면과 로그인을 준다.
    expect(postsTo(stack, url).length).toBeGreaterThanOrEqual(steps.length);
    if (path === '/b/') {
      await aiTab.page.reload();
      await expect(aiTab.page.getByRole('heading')).toHaveText('로그인됨');
    }
    await aiTab.page.close();
  });
}

test('틀린 비밀번호: 세 번 틀리면 rejected 이고 친 값은 어디에도 없다', async ({ stack }) => {
  const { mark, url, aiTab } = await ambush(stack, '/c/', (typed) => ({ ...typed, password: 'other' }));
  const login = await request(stack, url);

  const phone = await confirm(stack);
  const restore = await shortenQuiet(stack);

  for (let i = 0; i < 3; i++) await enter(phone, { username: mark.username, password: mark.password });

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'rejected' });
  await login.closed;
  await restore();
  await expectClean(stack, aiTab, mark);
  await aiTab.page.close();
});

test('단추 없음: 답을 보낼 때 단추가 없으면 넣지 않고 어디에도 없다', async ({ stack }) => {
  const { mark, url, aiTab } = await ambush(stack, '/a/');
  const login = await request(stack, url);
  const phone = await confirm(stack);
  await expect(phone.getByLabel('비밀번호')).toBeVisible();
  await login.dedicated.locator('button').evaluate((button) => button.remove());
  const typed = await watchInputs(login.dedicated);

  await enter(phone, { username: mark.username, password: mark.password });

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
  await expectClean(stack, aiTab, mark);
  await aiTab.page.close();
});

test('만료: 만료 뒤에 닿은 답은 받지 않고 어디에도 없다', async ({ stack }) => {
  const { mark, url, aiTab } = await ambush(stack, '/a/');
  const login = await request(stack, url);
  const phone = await confirm(stack);
  // 휴대폰이 보낸 답을 만료가 지날 때까지 붙든다.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await phone.route('**/answer*', async (route) => {
    await held;
    await route.continue();
  });
  const sending = phone.waitForRequest('**/answer*');
  await enter(phone, { username: mark.username, password: mark.password });
  const sent = await sending;

  stack.server.expireRequests();
  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'expired' });
  await login.closed;
  release();

  expect((await sent.response())!.status()).toBe(404);
  expect(postsTo(stack, url)).toEqual([]);
  await expectClean(stack, aiTab, mark);
  await phone.unrouteAll({ behavior: 'ignoreErrors' });
  await aiTab.page.close();
});
