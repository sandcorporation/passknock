// PR 검사의 계획(바뀐 경로 → 돌릴 잡)과 판정(잡 결과 → 통과).
//   node scripts/ci/gate.ts plan     바뀐 경로를 표준 입력으로 받아 $GITHUB_OUTPUT 에 쓸 줄을 낸다
//   node scripts/ci/gate.ts verdict  환경변수 NEEDS = toJSON(needs)
import { text } from 'node:stream/consumers';

export const JOBS = ['check', 'e2e', 'image'] as const;
export type Plan = Record<(typeof JOBS)[number], boolean>;
export type Needs = Record<string, { result: string; outputs?: Record<string, string> }>;

const DOCS = /\.md$|^(LICENSE|\.gitignore|\.gitattributes)$/;
/** 이것만 바뀌면 e2e 를 건너뛴다. */
const NOT_E2E = /^(Dockerfile|\.dockerignore|docker-compose(\.tailscale|\.auto-update)?\.yml|tailscale\/serve\.json|auto-update\/updater\.sh|\.env\.example|scripts\/ci\/image-smoke\.sh|scripts\/ci\/update-smoke\.ts|scripts\/ci\/sea-smoke\.ts)$/;
/** 이것만 바뀌면 이미지를 건너뛴다. 모르는 경로는 굽는다. */
const NOT_IMAGE = /^(e2e\/(?!package\.json$)|extension\/(?!package\.json$)|[^/]+\/test\/|scripts\/ci\/sea-smoke\.ts$|eslint\.config\.js$|vitest\.config\.ts$)/;

export function plan(files: string[], { draft = false, all = false } = {}): Plan {
  const code = files.filter((file) => !DOCS.test(file));
  return {
    // 두 README 의 환경변수 표, 절, 명령은 단위 시험이 대조한다.
    check: all || code.length > 0 || files.some((file) => /^README(\.ko)?\.md$/.test(file)),
    e2e: !draft && (all || code.some((file) => !NOT_E2E.test(file))),
    image: !draft && (all || code.some((file) => !NOT_IMAGE.test(file))),
  };
}

/** 통과하지 못한 까닭. 비어 있으면 통과다. */
export function verdict(needs: Needs): string[] {
  const planned = needs.plan;
  if (planned?.result !== 'success') return [`plan: ${planned?.result ?? '없음'}`];
  return JOBS.flatMap((job) => {
    const wanted = planned.outputs?.[job];
    const result = needs[job]?.result ?? '없음';
    const passed = result === 'success' || (result === 'skipped' && wanted === 'false');
    return passed ? [] : [`${job}: ${result} (계획 ${wanted ?? '없음'})`];
  });
}

if (import.meta.main) {
  if (process.argv[2] === 'plan') {
    const files = (await text(process.stdin)).split('\n').filter(Boolean);
    const event = process.env.EVENT_NAME;
    const result = plan(files, { draft: process.env.DRAFT === 'true', all: event !== 'pull_request' });
    for (const job of JOBS) console.log(`${job}=${result[job]}`);
  } else if (process.argv[2] === 'verdict') {
    const failures = verdict(JSON.parse(process.env.NEEDS ?? '{}') as Needs);
    for (const line of failures) console.error(line);
    process.exitCode = failures.length ? 1 : 0;
  } else {
    process.exitCode = 2;
  }
}
