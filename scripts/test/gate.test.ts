import { describe, expect, it } from 'vitest';
import { plan, verdict, type Needs } from '../ci/gate.ts';

const needs = (
  results: Partial<Record<'plan' | 'check' | 'e2e' | 'image', string>>,
  outputs: Record<string, string> = { check: 'true', e2e: 'true', image: 'true' },
): Needs => ({
  plan: { result: results.plan ?? 'success', outputs },
  check: { result: results.check ?? 'success' },
  e2e: { result: results.e2e ?? 'success' },
  image: { result: results.image ?? 'success' },
});

describe('계획', () => {
  it('문서만 바뀌면 무거운 잡이 없다', () => {
    expect(plan(['docs/a.md', 'LICENSE'])).toEqual({ check: false, e2e: false, image: false });
  });
  it('README 는 가벼운 칸을 돌린다', () => {
    for (const readme of ['README.md', 'README.ko.md']) {
      expect(plan([readme])).toEqual({ check: true, e2e: false, image: false });
    }
  });
  it('바뀐 경로로 잡을 고른다', () => {
    expect(plan(['server/src/app.ts'])).toEqual({ check: true, e2e: true, image: true });
    expect(plan(['extension/src/login.ts'])).toEqual({ check: true, e2e: true, image: false });
    expect(plan(['Dockerfile'])).toEqual({ check: true, e2e: false, image: true });
    for (const file of ['docker-compose.auto-update.yml', 'auto-update/updater.sh', 'scripts/ci/update-smoke.ts']) {
      expect(plan([file])).toEqual({ check: true, e2e: false, image: true });
    }
    expect(plan(['extension/package.json']).image).toBe(true);
    expect(plan(['scripts/ci/sea-smoke.ts'])).toEqual({ check: true, e2e: false, image: false });
    expect(plan(['.github/workflows/pr-check.yml'])).toEqual({ check: true, e2e: true, image: true });
  });
  it('초안은 가벼운 칸만, 손으로 돌리면 전부', () => {
    expect(plan(['server/src/app.ts'], { draft: true })).toEqual({ check: true, e2e: false, image: false });
    expect(plan([], { all: true })).toEqual({ check: true, e2e: true, image: true });
  });
});

describe('판정', () => {
  it('모두 성공하면 통과', () => {
    expect(verdict(needs({}))).toEqual([]);
  });
  it.each(['failure', 'cancelled'])('앞 잡이 %s 면 실패', (result) => {
    for (const job of ['plan', 'check', 'e2e', 'image'] as const) {
      expect(verdict(needs({ [job]: result }))).not.toEqual([]);
    }
  });
  it('건너뜀은 계획이 뺀 잡만 통과', () => {
    expect(verdict(needs({ e2e: 'skipped' }))).not.toEqual([]);
    expect(verdict(needs({ e2e: 'skipped' }, { check: 'true', e2e: 'false', image: 'true' }))).toEqual([]);
    expect(verdict(needs({ e2e: 'skipped' }, {}))).not.toEqual([]);
  });
});
