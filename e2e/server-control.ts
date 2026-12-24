// 시험 서버 프로세스에 미리 읽힌다. 부모가 말하면 10분 타이머를 바로 부르고, 로그에 표시 줄을 낸다.
// 제품 코드와 HTTP 길은 그대로이고, 시각을 당기고, 시험이 달라고 하면 `challenge` 의 메시지 형식만 낮춰 알린다.
import { createRequire } from 'node:module';
import { REQUEST_TTL_MS } from '../server/src/requests.ts';

const maxFormat = process.env.E2E_SERVER_MAX_FORMAT;
if (maxFormat) {
  // 서버가 쓰는 것과 같은 `ws`
  const { WebSocket } = createRequire(new URL('../server/package.json', import.meta.url))('ws') as {
    WebSocket: { prototype: { send: (this: object, data: string, ...rest: unknown[]) => void } };
  };
  const { send } = WebSocket.prototype;
  WebSocket.prototype.send = function (data, ...rest) {
    const message = JSON.parse(data) as { type: string };
    const sent = message.type === 'challenge' ? JSON.stringify({ ...message, maxFormat: Number(maxFormat) }) : data;
    send.call(this, sent, ...rest);
  };
}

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
