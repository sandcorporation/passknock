// 아이폰은 브라우저와 홈 화면 앱의 저장소가 달라, 브라우저에서 등록하면 홈 화면 앱에서 다시 등록해야 한다.

export interface Browsing {
  userAgent: string;
  /** 홈 화면에서 연 앱 */
  standalone: boolean;
}

export function inIphoneBrowser({ userAgent, standalone }: Browsing): boolean {
  return !standalone && /iPhone/.test(userAgent);
}
