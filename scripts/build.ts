// 확장(extension/dist)과 휴대폰 웹(server/web/dist)을 묶는다.
import { createHash } from 'node:crypto';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';
import { BUILD } from '../server/web/outdated.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const common: BuildOptions = {
  absWorkingDir: root,
  bundle: true,
  target: 'chrome116',
  logLevel: 'warning',
};

/** 휴대폰 웹은 자기 내용에서 만든 판 값을 품는다. 서버의 것과 다르면 화면이 다시 열린다. */
async function buildPhoneWeb(): Promise<void> {
  const { outputFiles } = await build({
    ...common,
    entryPoints: { app: 'server/web/main.ts' },
    outdir: 'server/web/dist',
    format: 'esm',
    write: false,
  });
  const code = outputFiles[0]!.text;
  if (!code.includes(BUILD)) throw new Error('build placeholder missing');
  const id = createHash('sha256').update(code).digest('hex').slice(0, 16);
  await mkdir(`${root}server/web/dist`, { recursive: true });
  await writeFile(`${root}server/web/dist/app.js`, code.replace(BUILD, id));
}

await Promise.all([
  build({ ...common, entryPoints: { background: 'extension/src/background.ts' }, outdir: 'extension/dist', format: 'esm' }),
  build({ ...common, entryPoints: { options: 'extension/src/options.ts' }, outdir: 'extension/dist', format: 'esm' }),
  build({ ...common, entryPoints: { page: 'extension/src/page/entry.ts' }, outdir: 'extension/dist', format: 'iife' }),
  buildPhoneWeb(),
  build({ ...common, entryPoints: { sw: 'server/web/sw.ts' }, outdir: 'server/web/dist', format: 'iife' }),
]);
for (const file of ['manifest.json', 'options.html', '_locales', 'icons']) {
  await cp(`${root}extension/${file}`, `${root}extension/dist/${file}`, { recursive: true });
}
// 휴대폰 웹과 확장 설정 화면은 같은 CSS 를 쓴다.
await cp(`${root}server/web/public/app.css`, `${root}extension/dist/app.css`);
