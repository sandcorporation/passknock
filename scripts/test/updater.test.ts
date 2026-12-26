// `auto-update/updater.sh` 를 가짜 `docker`·`date`·`sleep` 로 돌린다. 시간이 지나야 보이는 것만 본다.
// 실제 도커로는 `scripts/ci/update-smoke.ts` 가 본다.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../auto-update/updater.sh', import.meta.url));

// 바깥 명령을 셸 함수로 갈아 끼운다. 새 이미지는 있고 `up` 은 늘 실패한다. 서버에 물은 때를 `asked` 에 적는다.
// `UP_LEAVES` 는 실패한 `up` 이 남긴 새 컨테이너의 상태다(`running`·`stopped`). 비면 도는 컨테이너가 그대로다.
const FAKES = `
docker() {
  case "$*" in
    *'compose.project"'*) echo project ;;
    *'config --images'*) echo passknock:latest ;;
    'ps -q '*) [ -e "$STATE/stopped" ] || echo container ;;
    'ps '*) echo container ;;
    *'{{.Image}}'*) if [ -e "$STATE/replaced" ]; then echo sha256:latest; else echo sha256:running; fi ;;
    *'{{.Id}}'*) echo sha256:latest ;;
    'image inspect '*sha256:running) [ -z "$RUNNING_GONE" ] || return 1; echo "content of $RUNNING" ;;
    'image inspect '*sha256:latest) echo "content of latest" ;;
    *prepare-update) read -r now < "$STATE/now"; echo "$now" >> "$STATE/asked" ;;
    *' up -d '*)
      [ -z "$UP_LEAVES" ] || : > "$STATE/replaced"
      [ "$UP_LEAVES" != stopped ] || : > "$STATE/stopped"
      return 1
      ;;
  esac
}
hostname() { echo updater; }
timeout() { shift; "$@"; }
date() { read -r now < "$STATE/now"; echo "$now"; }
# 한 번 잘 때마다 다음 주기의 시각으로 간다. 시각이 다하면 updater 를 멈춘다.
sleep() {
  read -r now < "$STATE/now"
  next=
  found=
  for time in $TIMES; do
    [ -z "$found" ] || { next=$time; break; }
    [ "$time" != "$now" ] || found=1
  done
  if [ -n "$next" ]; then echo "$next" > "$STATE/now"; else kill -TERM $$; fi
}
`;

/** `times` 의 시각마다 한 주기씩 돈다. */
function run(times: number[], env: Record<string, string> = {}) {
  const state = mkdtempSync(join(tmpdir(), 'passknock-updater-'));
  try {
    writeFileSync(join(state, 'fakes.sh'), FAKES);
    writeFileSync(join(state, 'now'), `${times[0]}\n`);
    writeFileSync(join(state, 'asked'), '');
    const output = execFileSync('sh', ['-c', '. "$1"; . "$2"', 'sh', join(state, 'fakes.sh'), script], {
      encoding: 'utf8',
      timeout: 900,
      env: {
        PATH: process.env.PATH,
        STATE: state,
        TIMES: times.join(' '),
        RUNNING: 'running',
        RUNNING_GONE: '',
        UP_LEAVES: '',
        ...env,
      },
    });
    const asked = readFileSync(join(state, 'asked'), 'utf8').split('\n').filter(Boolean).map(Number);
    return { asked, lines: output.split('\n').filter((line) => line.startsWith('failed:')) };
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === 'win32')('updater.sh', () => {
  it('바꾸기가 실패한 이미지는 10분부터 두 배씩, 하루까지 늘려 다시 해 본다', () => {
    const day = 86_400;
    // 첫 간격은 1초 앞에서 묻지 않는 것까지 본다. 그 뒤는 하루씩 건너뛰어 간격을 키우고, 끝에서 하루를 넘지 않는 것을 본다.
    const times = [0, 599, 600];
    for (let tries = 1; tries <= 7; tries += 1) times.push(600 + tries * day);
    const last = times.at(-1)!;
    times.push(last + day - 1, last + day);

    const { asked, lines } = run(times);

    expect(asked).toEqual(times.filter((time) => time !== 599 && time !== last + day - 1));
    expect(lines.map((line) => Number(/in about (\d+) minutes/.exec(line)![1]))).toEqual([
      10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440,
    ]);
  });

  it('주기가 길면 두 주기부터 늘린다', () => {
    const { asked, lines } = run([0, 3600, 7200], { PASSKNOCK_UPDATE_INTERVAL: '3600' });
    expect(asked).toEqual([0, 7200]);
    expect(lines[0]).toContain('in about 120 minutes');
  });

  it.each(['running', 'stopped'])('새 이미지로 바뀌었지만 healthy 가 아니면(%s) 다시 해 본다고 적지 않는다', (state) => {
    const { lines } = run([0], { UP_LEAVES: state });
    expect(lines).toEqual([
      'failed: passknock was replaced with the new image but is not healthy. The updater leaves it as it is. See "docker compose logs passknock" and fix it by hand',
    ]);
  });

  it('도는 이미지를 찾지 못하면 새 이미지로 본다', () => {
    expect(run([0], { RUNNING: 'latest' }).asked).toEqual([]);
    expect(run([0], { RUNNING: 'latest', RUNNING_GONE: '1' }).asked).toEqual([0]);
  });
});
