// 확장의 로그인 순서가 탭과 페이지에 바라는 것. 크롬 구현은 tabs.ts, 시험은 가짜를 넣는다.
import type { FieldKind, FieldValues } from '@passknock/protocol';

export interface PageTarget {
  origin: string;
  fieldKinds: FieldKind[];
  /** 폼이 값을 보내는 출처 */
  formOrigin: string;
}

/** 이어 입력할 수 없게 하는 것. `passkey`·`iframe` 은 칸이 하나도 없을 때만 본다. */
export type Blocker = 'captcha' | 'passkey' | 'iframe';

export interface PageView extends PageTarget {
  hasButton: boolean;
  /** 아이디를 묻던 화면으로 되돌아왔는지 가르는 표식. 아이디 칸이 없으면 빈 글 */
  screen: string;
  blocker?: Blocker;
  documentId: string;
}

export interface DedicatedTab {
  /** 지금 최상위 문서의 모습. 칸이 나타날 때까지 `waitMs` 만큼 기다리고, 그사이 문서가 넘어가면 새 문서를 본다. */
  inspect(waitMs: number): Promise<PageView | undefined>;
  /**
   * 그 문서가 `expected` 그대로일 때만 입력하고 누른다. 다음 화면이 자리 잡으면 그 모습을 준다.
   * 문서가 바뀔 수도, 같은 문서의 칸만 바뀔 수도 있다. 넣지 못했거나 탭이 닫혔으면 undefined.
   * 꺼진 단추가 값을 넣은 뒤에도 켜지지 않았으면 누르지 않고 `button_disabled`.
   */
  submit(documentId: string, expected: PageTarget, values: FieldValues): Promise<PageView | 'button_disabled' | undefined>;
  close(): Promise<void>;
}

export interface Browser {
  open(url: string): Promise<DedicatedTab>;
}
