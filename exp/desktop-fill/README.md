# desktop-fill (버리는 시험, 병합하지 않는다)

PC 앱 로그인 창에 UI 자동화로 값이 들어가는지 `windows-latest` 에서만 잰다(`.github/workflows/desktop-fill.yml`). 창을 띄우므로 다른 컴퓨터에서 돌리지 않는다.

| 곳 | 내용 |
|---|---|
| `web/` · `electron/` | React 제어 입력 로그인 화면과 Electron 창 |
| `apps/` | WinForms · WPF · WebView2 창, 앞을 가리는 창 |
| `qt/` | Qt Widgets 창 |
| `probe/` | UI 자동화(COM) 도구와 결과 표 |
