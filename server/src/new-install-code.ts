// `node server/src/main.ts install-code` 와 같다. 이 경로를 쓰던 설치를 위해 둔다.
import { newInstallCode } from './install-code-command.ts';

newInstallCode(process.env);
