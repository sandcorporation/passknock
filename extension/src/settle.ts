// 첫 화면과 누른 뒤 다음 화면이 자리 잡을 때까지. 크롬의 통신·탭 알림은 tabs.ts 가 넣는다.
import type { PageView } from './browser.ts';

/** 통신·탭의 움직임이 이만큼 없으면 자리 잡은 것으로 본다. */
export const QUIET_MS = 500;
/** 다른 칸이 나타난 뒤, 누르며 시작한 통신이 알려질 틈 */
export const FRESH_MS = 100;
/** 조용해지지 않는 페이지는 이때의 모습으로 판단한다. */
export const SETTLE_TIMEOUT_MS = 10_000;

/** `moved` 는 통신·탭의 움직임, `loaded` 는 문서 로드 끝, `fresh` 는 낸 것과 다른 칸이 나타남 */
export type Activity = 'moved' | 'loaded' | 'fresh' | 'closed';

export interface SettleDeps {
  /** 지금 문서의 모습. 넘어가는 중이면 undefined */
  look(): Promise<PageView | undefined>;
  /** 누른 뒤에 시작한 통신이 남았거나 탭이 읽는 중 */
  busy(): Promise<boolean>;
  after(ms: number, run: () => void): () => void;
}

export interface Settling {
  activity(kind: Activity): void;
  /** 자리 잡은 화면. 탭이 닫혔으면 undefined */
  view: Promise<PageView | undefined>;
}

/** `submitted` 는 값을 낸 문서의 id */
export function settle(submitted: string, deps: SettleDeps): Settling {
  let resolve: (view: PageView | undefined) => void = () => {};
  const view = new Promise<PageView | undefined>((done) => (resolve = done));
  let done = false;
  /** 움직임의 번호. 살피는 사이에 움직였으면 그 살핌은 버린다. */
  let moves = 0;
  let cancelQuiet = () => {};

  const finish = (result: PageView | undefined) => {
    if (done) return;
    done = true;
    cancelQuiet();
    cancelDeadline();
    resolve(result);
  };
  const arm = (ms: number) => {
    cancelQuiet();
    cancelQuiet = deps.after(ms, () => void check(() => true, true));
  };
  /** 통신이 없고 `accept` 에 맞는 화면이면 끝낸다. */
  async function check(accept: (view: PageView) => boolean, rearm: boolean): Promise<void> {
    const at = moves;
    const seen = (await deps.busy()) ? undefined : await deps.look();
    if (done || at !== moves) return;
    if (seen && accept(seen)) finish(seen);
    else if (rearm) arm(QUIET_MS);
  }

  const cancelDeadline = deps.after(SETTLE_TIMEOUT_MS, () => void deps.look().then(finish));
  arm(QUIET_MS);

  return {
    view,
    activity(kind) {
      if (done) return;
      if (kind === 'closed') return finish(undefined);
      moves++;
      arm(kind === 'fresh' ? FRESH_MS : QUIET_MS);
      // 새 문서에 칸이 있으면 더 기다리지 않는다. 없으면 나중에 그려질 수 있어 조용해지기를 기다린다.
      if (kind === 'loaded') void check((seen) => seen.documentId !== submitted && seen.fieldKinds.length > 0, false);
    },
  };
}

/** 넣은 호출의 답이 오가는 틈. 기다리는 시간이 지나고도 이만큼 답이 없으면 잃은 것이다. */
export const REPLY_MS = 1_000;

/**
 * `reply` 가 `ms` 안에 오지 않으면 undefined.
 * 뒤로 가기 캐시에 남은 문서에 넣은 호출은 답도 거절도 오지 않을 수 있다.
 */
export async function answered<T>(reply: Promise<T>, ms: number, after: SettleDeps['after']): Promise<T | undefined> {
  let cancel = () => {};
  const late = new Promise<undefined>((resolve) => (cancel = after(ms, () => resolve(undefined))));
  try {
    return await Promise.race([reply, late]);
  } finally {
    cancel();
  }
}

export interface ArriveDeps {
  /** 지금 문서를 본다. 칸이 나타날 때까지 `waitMs` 만큼 기다린다. 그사이 문서가 넘어가면 undefined 거나 답이 없다. */
  look(waitMs: number): Promise<PageView | undefined>;
  /** 지금부터 문서 로드가 끝나면 참. `waitMs` 가 지나거나 탭이 닫히면 거짓. `finish` 는 그만 듣는다. */
  loaded(waitMs: number): { result: Promise<boolean>; finish(hit: boolean): void };
  now(): number;
}

/**
 * 첫 화면. 보는 사이 문서가 넘어가면 새 문서가 다 읽힌 뒤 남은 시간 안에서 다시 본다.
 * 넘어간 문서가 뒤로 가기 캐시에 남으면 그 살핌은 답이 없어, 로드가 끝나면 버린다.
 */
export async function arrive(waitMs: number, deps: ArriveDeps): Promise<PageView | undefined> {
  // 기다리지 않는 재확인은 한 번만 본다. 그사이의 로드(iframe 등)에 버리지 않는다.
  if (waitMs === 0) return deps.look(0);
  const deadline = deps.now() + waitMs;
  for (;;) {
    const left = Math.max(deadline - deps.now(), 0);
    // 살피기 전에 듣기 시작해야 살피는 사이에 끝난 로드를 잃지 않는다.
    const next = deps.loaded(left + REPLY_MS);
    const view = await Promise.race([deps.look(left), next.result.then(() => undefined)]);
    if (view || left === 0 || !(await next.result)) {
      next.finish(false);
      return view;
    }
  }
}
