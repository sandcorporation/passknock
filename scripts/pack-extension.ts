// 묶은 확장(extension/dist)을 zip 으로 만든다. manifest.json 이 zip 의 맨 위에 온다.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(root, process.argv[2] ?? 'dist/passknock-extension.zip');

mkdirSync(dirname(output), { recursive: true });
rmSync(output, { force: true });
execFileSync('zip', ['-q', '-r', '-X', output, '.'], { cwd: resolve(root, 'extension/dist') });
console.log(output);
