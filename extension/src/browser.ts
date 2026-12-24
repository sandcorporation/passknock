// 확장의 로그인 순서가 탭과 페이지에 바라는 것. 크롬 구현은 tabs.ts, 시험은 가짜를 넣는다.
import type { FieldKind, FieldValues } from '@passknock/protocol';

export interface PageTarget {
  origin: string;
  fieldKinds: FieldKind[];
  /** 폼이 값을 보내는 출처 */
  formOrigin: string;
}

export interface PageView extends PageTarget {
  hasButton: boolean;
  documentId: string;
}

export interface DedicatedTab {
  /** 지금 최상위 문서의 모습. 칸이 나타날 때까지 `waitMs` 만큼 기다린다. */
  inspect(waitMs: number): Promise<PageView | undefined>;
  /** 그 문서가 `expected` 그대로일 때만 입력하고 누른다. 다음 문서가 뜨면 참. */
  submit(documentId: string, expected: PageTarget, values: FieldValues): Promise<boolean>;
  close(): Promise<void>;
}

export interface Browser {
  open(url: string): Promise<DedicatedTab>;
}
