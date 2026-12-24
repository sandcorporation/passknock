// 휴대폰의 긴 조회. 연결이 끊기면 간격을 늘려 가며 다시 묻는다. 값을 보내는 호출은 여기로 오지 않는다.
import type { DeviceCall } from '@passknock/protocol';

export const FIRST_RETRY_MS = 1_000;
export const MAX_RETRY_MS = 30_000;

export interface PollDeps {
  after(ms: number, run: () => void): () => void;
  /** 다시 이어졌을 수 있는 때(망이 돌아오거나 화면이 다시 보인다)를 듣는다. 돌려주는 것은 그만 듣는다. */
  onWake(run: () => void): () => void;
  /** 닿지 않는 조회가 있는지 */
  down(is: boolean): void;
}

/**
 * `path` 를 조회한다. 끊겼거나 깨어나 다시 물을 때는 바로 답이 오는 `again` 으로 묻는다.
 * 본문까지 다 받은 답을 준다. 401·404 처럼 다시 물어도 같은 답은 그대로 준다.
 */
export type Poll = (path: string, again: string, signal?: AbortSignal) => Promise<Response>;

export const browserDeps = (down: PollDeps['down']): PollDeps => ({
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  onWake(run) {
    const shown = () => {
      if (document.visibilityState === 'visible') run();
    };
    addEventListener('online', run);
    document.addEventListener('visibilitychange', shown);
    return () => {
      removeEventListener('online', run);
      document.removeEventListener('visibilitychange', shown);
    };
  },
  down,
});

/** `ms` 가 지나거나, 깨어나거나, 거두면 풀린다. */
function pause(ms: number, deps: PollDeps, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      cancel();
      unlisten();
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const cancel = deps.after(ms, done);
    const unlisten = deps.onWake(done);
    signal?.addEventListener('abort', done);
  });
}

export function createPoll(call: DeviceCall, deps: PollDeps): Poll {
  const unreached = new Set<object>();
  return async (path, again, signal) => {
    const self = {};
    let next = path;
    let delay = FIRST_RETRY_MS;
    try {
      for (;;) {
        signal?.throwIfAborted();
        // 깨어나면 걸어 둔 조회를 거두고 새로 묻는다. 끊긴 줄 모르고 매달린 것도 있다.
        const attempt = new AbortController();
        const drop = () => attempt.abort();
        signal?.addEventListener('abort', drop);
        const unlisten = deps.onWake(drop);
        try {
          const response = await call('GET', next, '', attempt.signal);
          // 5xx 는 서버에 닿지 못한 것과 같다(다시 뜨는 중이거나 앞의 프록시).
          if (response.status < 500) {
            const body = await response.arrayBuffer();
            return new Response(body.byteLength ? body : null, { status: response.status });
          }
        } catch {
          // 닿지 않았거나, 받다 끊겼거나, 거뒀다.
        } finally {
          unlisten();
          signal?.removeEventListener('abort', drop);
        }
        signal?.throwIfAborted();
        next = again;
        if (attempt.signal.aborted) {
          delay = FIRST_RETRY_MS;
          continue;
        }
        unreached.add(self);
        deps.down(true);
        await pause(delay, deps, signal);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      }
    } finally {
      if (unreached.delete(self)) deps.down(unreached.size > 0);
    }
  };
}
