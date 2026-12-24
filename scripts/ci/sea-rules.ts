// 서버를 Node 단일 실행 파일로 묶을 수 있게 지키는 규칙. 단위 시험이 돌린다.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

interface Manifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  gypfile?: boolean;
  os?: string[];
  cpu?: string[];
}

const manifest = (directory: string) => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as Manifest;

/** Node 가 찾는 순서로 위로 올라가며 설치된 패키지를 찾는다. */
function installed(from: string, name: string): string | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (directory === dirname(directory)) return undefined;
  }
}

function isNative(directory: string): boolean {
  const { gypfile, os, cpu } = manifest(directory);
  if (gypfile || os || cpu) return true;
  return readdirSync(directory, { recursive: true, encoding: 'utf8' }).some(
    (file) => !file.startsWith('node_modules') && /(^|[\\/])binding\.gyp$|\.node$/.test(file),
  );
}

/** `root` 패키지의 운영 의존성(전이 포함) 가운데 네이티브 모듈이 든 패키지 이름 */
export function nativePackages(root: string): string[] {
  const seen = new Set<string>();
  const found = new Set<string>();
  const queue = [realpathSync(root)];
  for (let directory = queue.pop(); directory; directory = queue.pop()) {
    const { dependencies, optionalDependencies, peerDependencies } = manifest(directory);
    for (const name of Object.keys({ ...peerDependencies, ...optionalDependencies, ...dependencies })) {
      const next = installed(directory, name);
      // 선택 의존성과 peer 는 없을 수 있다.
      if (!next) {
        if (dependencies?.[name] && !optionalDependencies?.[name]) throw new Error(`not installed: ${name}`);
        continue;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
      if (isNative(next)) found.add(name);
    }
  }
  return [...found].sort();
}

/** `directories` 의 TS 파일 가운데 `import.meta.url` 을 쓰는 것. `root` 기준 경로다. */
export function importMetaUrlUsers(root: string, directories: string[]): string[] {
  return directories
    .flatMap((directory) =>
      readdirSync(join(root, directory), { recursive: true, encoding: 'utf8' }).map((file) => join(root, directory, file)),
    )
    .filter((file) => file.endsWith('.ts') && /import\s*\.\s*meta\b(?!\s*\.\s*main\b)/.test(readFileSync(file, 'utf8')))
    .map((file) => relative(root, file).replaceAll('\\', '/'))
    .sort();
}
