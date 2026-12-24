// B: 공개 로그인 화면에서 칸·단추를 찾는지 본다. 제출하지 않는다. 'test' 를 넣고 바로 비운다.
import { withExtension } from './lib.mjs';

const SITES = {
  네이버: 'https://nid.naver.com/nidlogin.login',
  카카오: 'https://accounts.kakao.com/login?continue=https%3A%2F%2Faccounts.kakao.com%2Fweblogin%2Faccount',
  GitHub: 'https://github.com/login',
  구글: 'https://accounts.google.com/signin',
  쿠팡: 'https://login.coupang.com/login/login.pang',
};

await withExtension({ headless: false }, async (context, worker) => {
  for (const [name, url] of Object.entries(SITES)) {
    const info = await worker.evaluate((u) => globalThis.inspectLogin(u), url);
    console.log(JSON.stringify({ name, ...info }));
  }
});
