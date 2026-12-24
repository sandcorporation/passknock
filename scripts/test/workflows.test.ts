import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../.github/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const workflows = readdirSync(new URL('workflows/', root)).map((name) => `workflows/${name}`);
const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

describe('워크플로', () => {
  it('모든 잡의 한도는 10분', () => {
    for (const path of workflows) {
      const text = read(path);
      expect(count(text, /^ {4}timeout-minutes: (10|[1-9])$/gm), path).toBe(count(text, /^ {4}runs-on:/gm));
    }
  });
  it('확장 zip 은 전체 이력으로 버전을 내고, 낸 zip 은 덮어쓰지 않는다', () => {
    const extension = read('workflows/release.yml').split('\n  extension:\n')[1]!;
    expect(extension).toContain('fetch-depth: 0');
    expect(extension).toContain('pnpm pack:extension --release');
    expect(extension).not.toContain('--clobber');
  });
  it('남의 액션은 커밋으로 고정한다', () => {
    for (const path of [...workflows, 'actions/setup/action.yml']) {
      for (const [, uses] of read(path).matchAll(/uses: (\S+)/g)) {
        expect(uses, path).toMatch(/^\.\/|@[0-9a-f]{40}$/);
      }
    }
  });
});
