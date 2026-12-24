// 묶은 확장(extension/dist)을 zip 으로 만든다. manifest.json 이 zip 의 맨 위에 온다.
// 크롬 웹 스토어는 올릴 때마다 더 큰 버전을 받는다. 버전은 커밋 수(`1.0.<수>`)라 같은 커밋은 같은 버전이다.
// 이력이 없으면(얕은 복제·git 없음) manifest 의 버전 그대로 묶고, `--release` 는 거절한다.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function releaseVersion(repository: string): string | undefined {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    if (git('rev-parse', '--is-shallow-repository') !== 'false') return undefined;
    const commits = Number(git('rev-list', '--count', 'HEAD'));
    // 크롬의 버전 한 자리는 65535 까지다. 넘기 전에 가운데 자리를 올려야 한다.
    if (commits > 65_535) throw new RangeError('version');
    return `1.0.${commits}`;
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return undefined;
  }
}

function pack(args: string[]): void {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const release = args.includes('--release');
  const output = resolve(root, args.find((arg) => arg !== '--release') ?? 'dist/passknock-extension.zip');
  const version = releaseVersion(root);
  if (release && !version) throw new Error('a release needs the full git history');

  const staging = mkdtempSync(join(tmpdir(), 'passknock-pack-'));
  try {
    cpSync(resolve(root, 'extension/dist'), staging, { recursive: true });
    const path = join(staging, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version: string };
    if (version) manifest.version = version;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(dirname(output), { recursive: true });
    rmSync(output, { force: true });
    execFileSync('zip', ['-q', '-r', '-X', output, '.'], { cwd: staging });
    console.log(`${output} ${manifest.version}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (import.meta.main) pack(process.argv.slice(2));
