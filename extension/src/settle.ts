// 누른 뒤 다음 화면이 자리 잡을 때까지. 크롬의 통신·탭 알림은 tabs.ts 가 넣는다.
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
