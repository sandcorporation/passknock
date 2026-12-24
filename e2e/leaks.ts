// 표식 값이 새는지 본다: AI 탭에 심는 감지기와, 서버 밖과 휴대폰 저장소에 남는 것의 검색기.
import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import type { Account } from './site/flows.ts';
import type { Stack } from './fixtures.ts';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const letters = (length: number) => Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/**
 * 시험마다 새 표식 값. URL 인코딩과 base64 가 원문과 달라지는 글자를 섞는다.
 * 인증번호는 여섯 칸에 맞춰 짧아서, 토큰·id·해시·암호문(base64url, 16진)에 없는 `~` 와 `!` 를 넣어 우연히 겹치지 않게 한다.
 */
export function freshMark(): Account {
  const id = randomUUID().slice(0, 8);
  return {
    username: `pk.user+${id}@example.com`,
    password: `Pk!${id} &=/?`,
    code: `${letters(2)}~${letters(2)}!`,
  };
}

/** 원문, URL 인코딩 두 가지, base64 와 base64url. base64 는 다른 글 가운데에 든 세 가지 자리맞춤도 본다. */
export function needlesOf(value: string): string[] {
  const bytes = Buffer.from(value);
  const percent = [encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)];
  const lower = percent.map((text) => text.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()));
  const base64 = [0, 1, 2].flatMap((offset) => {
    const padded = Buffer.concat([Buffer.alloc(offset), bytes]);
    // 앞뒤의 이웃 바이트에 따라 바뀌는 글자는 뺀다.
    const stable = padded.toString('base64').slice(Math.ceil((offset * 8) / 6), Math.floor((padded.length * 8) / 6));
    return [stable, stable.replaceAll('+', '-').replaceAll('/', '_')];
  });
  return [...new Set([value, ...percent, ...lower, ...base64])];
}

/** `texts` 에 `value` 가 어떤 꼴로든 나온 횟수 */
export function count(texts: string[], value: string): number {
  const needles = needlesOf(value);
  return texts.reduce((sum, text) => sum + needles.reduce((hits, n) => hits + text.split(n).length - 1, 0), 0);
}

const total = (texts: string[], mark: Account) =>
  Object.values(mark).reduce((sum: number, value: string) => sum + count(texts, value), 0);

export const AI_DETECTORS = ['input', 'keydown', 'fetch', 'xhr', 'poll', 'channel'] as const;
export const STORES = ['mcp', 'log', 'db', 'wal'] as const;
export const PHONE = ['idb', 'local', 'cache'] as const;
export const PLACES = [...AI_DETECTORS, ...STORES, ...PHONE];
export type Place = (typeof PLACES)[number];
type Seen = Record<(typeof AI_DETECTORS)[number], string[]>;

interface Spy {
  seen: Seen;
  ticks: number;
  poll(): void;
}

declare global {
  interface Window {
    pkSpy?: Spy;
  }
}

/** AI 가 자기 탭에 심는 스크립트. 문서가 살아 있는 동안 본 것을 모두 모은다. */
function spy(): void {
  const sets = {
    input: new Set<string>(),
    keydown: new Set<string>(),
    fetch: new Set<string>(),
    xhr: new Set<string>(),
    poll: new Set<string>(),
    channel: new Set<string>(),
  };
  const note = (kind: keyof typeof sets, text: string) => void (text && sets[kind].add(text));
  /** 칸 하나하나와, 한 글자씩 받는 칸들을 이어 붙인 것 */
  const fields = (root: Document) => {
    const inputs = [...root.querySelectorAll('input')];
    const boxes = inputs.filter((i) => i.maxLength === 1).map((i) => i.value);
    return [...inputs.map((i) => i.value), boxes.join('')].filter(Boolean).join('\n');
  };
  for (const type of ['input', 'change']) addEventListener(type, () => note('input', fields(document)), true);
  let typed = '';
  addEventListener('keydown', (event) => note('keydown', (typed += event.key.length === 1 ? event.key : '')), true);

  const body = (value: unknown) =>
    value instanceof FormData || value instanceof URLSearchParams
      ? new URLSearchParams(value as URLSearchParams).toString()
      : typeof value === 'string'
        ? value
        : '';
  const fetchNow = window.fetch.bind(window);
  window.fetch = (input, init) => {
    note('fetch', `${input instanceof Request ? input.url : String(input)}\n${body(init?.body)}`);
    return fetchNow(input, init);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const sendNow = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (value) {
    note('xhr', body(value));
    sendNow.call(this, value);
  };

  addEventListener('storage', (event) => note('channel', `${event.key}\n${event.newValue}`));
  addEventListener('message', (event) => note('channel', JSON.stringify(event.data)));
  new BroadcastChannel('passknock').addEventListener('message', (event) => note('channel', JSON.stringify(event.data)));

  const seen = () => Object.fromEntries(Object.entries(sets).map(([kind, set]) => [kind, [...set]])) as Seen;
  const found: Spy = {
    get seen() {
      return seen();
    },
    ticks: 0,
    poll() {
      found.ticks++;
      note('poll', fields(document));
      const opener = window.opener as Window | null;
      if (opener) note('channel', fields(opener.document));
      note('channel', [window.name, document.cookie, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join('\n'));
    },
  };
  window.pkSpy = found;
  setInterval(() => found.poll(), 20);
}

export interface AiTab {
  page: Page;
  /** 감지기마다 `mark` 를 본 횟수. 부를 때 한 번 더 살핀다. */
  hits(mark: Account): Promise<Record<(typeof AI_DETECTORS)[number], number>>;
  /** 감지기마다, 값 하나를 본 횟수 */
  hitsOf(value: string): Promise<Record<(typeof AI_DETECTORS)[number], number>>;
  /** 감지기가 살아서 폴링을 한 번 더 돌 때까지. 문서가 바뀌었으면 실패한다. */
  alive(): Promise<void>;
}

/** 새 AI 탭을 열고 감지기를 심는다. 로그인을 요청하기 전에 부른다. */
export async function plantSpy(stack: Stack, url: string): Promise<AiTab> {
  const page = await stack.context.newPage();
  await page.goto(url);
  await page.evaluate(spy);
  const read = () =>
    page.evaluate(() => {
      window.pkSpy!.poll();
      return window.pkSpy!.seen;
    });
  const tally = async (hits: (texts: string[]) => number) => {
    const seen = await read();
    return Object.fromEntries(AI_DETECTORS.map((kind) => [kind, hits(seen[kind])])) as Record<
      (typeof AI_DETECTORS)[number],
      number
    >;
  };
  return {
    page,
    hits: (mark) => tally((texts) => total(texts, mark)),
    hitsOf: (value) => tally((texts) => count(texts, value)),
    async alive() {
      const before = await page.evaluate(() => window.pkSpy!.ticks);
      await page.waitForFunction((ticks) => window.pkSpy!.ticks > ticks, before);
    },
  };
}

/** 파일을 바이트 그대로 읽는다. 없는 WAL 은 빈 글이다. */
export const fileText = (path: string): Promise<string> =>
  readFile(path, 'latin1').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });

/** 서버 밖으로 남는 네 곳 */
export async function stored(stack: Stack): Promise<Record<(typeof STORES)[number], string[]>> {
  await stack.server.flushed();
  return {
    mcp: stack.transcript,
    log: stack.server.logs,
    db: [await fileText(stack.databasePath)],
    wal: [await fileText(`${stack.databasePath}-wal`)],
  };
}

/** 휴대폰 화면의 출처에 남는 세 곳. 모든 DB, localStorage, 캐시의 글이고 바이트는 latin1 글로 바꾼다. */
export function phoneStored(phone: Page): Promise<Record<(typeof PHONE)[number], string[]>> {
  return phone.evaluate(async () => {
    const texts = async (value: unknown): Promise<string[]> => {
      if (value instanceof Blob) return texts(await value.arrayBuffer());
      if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        const bytes = ArrayBuffer.isView(value)
          ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          : new Uint8Array(value);
        return [Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')];
      }
      if (value instanceof Map || value instanceof Set) return texts([...value]);
      if (value && typeof value === 'object') return (await Promise.all(Object.entries(value).flat().map(texts))).flat();
      return [String(value)];
    };
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('indexeddb'));
      });

    const idb: string[] = [];
    for (const { name } of await indexedDB.databases()) {
      const database = await done(indexedDB.open(name!));
      for (const store of database.objectStoreNames) {
        const objects = database.transaction(store).objectStore(store);
        const found = await Promise.all([done(objects.getAllKeys()), done(objects.getAll())]);
        idb.push(name!, store, ...(await texts(found)));
      }
      database.close();
    }
    const cache: string[] = [];
    for (const name of await caches.keys()) {
      const opened = await caches.open(name);
      for (const request of await opened.keys()) {
        const response = (await opened.match(request))!;
        cache.push(name, request.url, ...(await texts([...response.headers])), ...(await texts(await response.blob())));
      }
    }
    return { idb, local: Object.entries({ ...localStorage }).flat() as string[], cache };
  });
}

export type Row = Partial<Record<Place, number>>;

/** 곳마다 `mark` 를 본 횟수 */
export function countStored<K extends string>(found: Record<K, string[]>, mark: Account): Record<K, number> {
  return Object.fromEntries(
    Object.entries<string[]>(found).map(([place, texts]) => [place, total(texts, mark)]),
  ) as Record<K, number>;
}
