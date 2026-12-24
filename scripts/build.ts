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
]);
for (const file of ['manifest.json', 'options.html']) {
  await cp(`${root}extension/${file}`, `${root}extension/dist/${file}`);
}
