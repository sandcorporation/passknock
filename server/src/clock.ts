export interface Clock {
  now(): number;
  /** 돌려주는 함수를 부르면 예약이 풀린다. */
  after(ms: number, run: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
