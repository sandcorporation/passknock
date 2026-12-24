// 화면과 알림의 글. 언어마다 표 하나다.
import { en } from './en.ts';
import { ko, PUSH_BODY, type Texts } from './ko.ts';

export { en, ko, PUSH_BODY, type Texts };

/** `navigator.language` 가 `ko` 로 시작하면 한국어, 그 밖은 영어 */
export const textsFor = (language: string): Texts => (/^ko\b/i.test(language) ? ko : en);

/** HTML 의 `lang` 과 `data-text`·`data-title` 을 채운다. */
export function localize(page: Document, texts: Texts): void {
  page.documentElement.lang = texts.lang;
  const text = (key: string | undefined) => texts.html[key as keyof Texts['html']];
  for (const node of page.querySelectorAll<HTMLElement>('[data-text]')) node.textContent = text(node.dataset.text);
  for (const node of page.querySelectorAll<HTMLElement>('[data-title]')) node.title = text(node.dataset.title);
}
