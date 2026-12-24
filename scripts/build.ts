// 확장(extension/dist)과 휴대폰 웹(server/web/dist)을 묶는다.
import { cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

const common: BuildOptions = {
  absWorkingDir: root,
  bundle: true,
  target: 'chrome116',
  logLevel: 'warning',
};

await Promise.all([
  build({ ...common, entryPoints: { background: 'extension/src/background.ts' }, outdir: 'extension/dist', format: 'esm' }),
  build({ ...common, entryPoints: { options: 'extension/src/options.ts' }, outdir: 'extension/dist', format: 'esm' }),
  build({ ...common, entryPoints: { page: 'extension/src/page/entry.ts' }, outdir: 'extension/dist', format: 'iife' }),
  build({ ...common, entryPoints: { app: 'server/web/main.ts' }, outdir: 'server/web/dist', format: 'esm' }),
  build({ ...common, entryPoints: { sw: 'server/web/sw.ts' }, outdir: 'server/web/dist', format: 'iife' }),
]);
for (const file of ['manifest.json', 'options.html']) {
  await cp(`${root}extension/${file}`, `${root}extension/dist/${file}`);
}
// 휴대폰 웹과 확장 설정 화면은 같은 CSS 를 쓴다.
await cp(`${root}server/web/public/app.css`, `${root}extension/dist/app.css`);
