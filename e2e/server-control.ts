// 시험 서버 프로세스에 미리 읽힌다. 부모가 말하면 10분 타이머를 바로 부르고, 로그에 표시 줄을 낸다.
// 제품 코드와 HTTP 길은 그대로이고, 시각만 당긴다.
import { REQUEST_TTL_MS } from '../server/src/requests.ts';

const real = globalThis.setTimeout;
const held = new Set<() => void>();

globalThis.setTimeout = ((run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  if (ms !== REQUEST_TTL_MS) return real(run, ms, ...args);
  const fire = () => {
    held.delete(fire);
    clearTimeout(timer);
    run(...args);
  };
  const timer = real(fire, ms);
  held.add(fire);
  return timer;
}) as typeof setTimeout;

process.on('message', (message: 'expire' | { mark: string }) => {
  if (message === 'expire') {
    for (const fire of [...held]) fire();
    return;
  }
  console.log(`out ${message.mark}`);
  console.error(`err ${message.mark}`);
});
// 부모와의 통로 때문에 서버가 끝나지 못하면 안 된다.
process.channel?.unref();
