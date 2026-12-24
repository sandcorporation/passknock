import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importMetaUrlUsers, nativePackages } from '../ci/sea-rules.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

let fake: string;
beforeEach(async () => {
  fake = await mkdtemp(join(tmpdir(), 'sea-rules-'));
});
afterEach(() => rm(fake, { recursive: true, force: true }));

async function write(path: string, content: string) {
  await mkdir(dirname(join(fake, path)), { recursive: true });
  await writeFile(join(fake, path), content);
}
const pkg = (path: string, body: object) => write(join(path, 'package.json'), JSON.stringify(body));

describe('단일 실행 파일로 묶는 규칙', () => {
  it('운영 의존성에 네이티브 모듈이 없다', () => {
    expect(nativePackages(join(root, 'server'))).toEqual([]);
  });

  it('전이·선택 의존성의 네이티브 모듈을 찾는다', async () => {
    await pkg('.', { dependencies: { plain: '1' } });
    await pkg('node_modules/plain', { dependencies: { gyp: '1' }, optionalDependencies: { binary: '1', absent: '1' } });
    await pkg('node_modules/gyp', {});
    await write('node_modules/gyp/binding.gyp', '{}');
    await pkg('node_modules/binary', {});
    await write('node_modules/binary/build/addon.node', '');
    expect(nativePackages(fake)).toEqual(['binary', 'gyp']);
  });

  it('`import.meta.url` 은 static.ts 한곳에서만 쓴다', () => {
    expect(importMetaUrlUsers(root, ['server/src', 'protocol/src'])).toEqual(['server/src/static.ts']);
  });

  it('`import.meta` 를 쓰는 다른 파일을 찾는다', async () => {
    await write('src/a.ts', "new URL('.', import.meta.url);");
    await write('src/b/c.ts', 'const { dirname } = import.meta;');
    await write('src/d.ts', 'if (import.meta.main) {}');
    expect(importMetaUrlUsers(fake, ['src'])).toEqual(['src/a.ts', 'src/b/c.ts']);
  });
});
