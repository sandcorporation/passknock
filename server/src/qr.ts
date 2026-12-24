// 로그에 찍어 휴대폰 카메라로 읽는 QR.
import { renderUnicodeCompact } from 'uqr';

/** 흰 글자와 검은 바탕. 256색 표의 정해진 두 색이라 터미널 테마에 뒤집히지 않는다. */
const COLORS = '\x1b[38;5;231m\x1b[48;5;16m';
const RESET = '\x1b[0m';

/** 글자 한 줄이 QR 두 줄이고, 채운 칸이 밝은 칸이다. 색을 지운 어두운 터미널에서도 같게 읽힌다. */
export function qrLines(text: string): string[] {
  return renderUnicodeCompact(text, { border: 4 })
    .split('\n')
    .map((line) => `${COLORS}${line}${RESET}`);
}
