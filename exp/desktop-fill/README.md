# desktop-fill (버리는 시험, 병합하지 않는다)

PC 앱 로그인 칸에 값이 제대로 들어갔는지 앱의 도움 없이 UI 자동화로 알 수 있는지, 비밀번호 칸이 든 문서의 주소가 읽히는지를 `windows-latest` 에서만 잰다(`.github/workflows/desktop-fill.yml`). 창을 띄우므로 다른 컴퓨터에서 돌리지 않는다.

| 곳 | 내용 |
|---|---|
| `web/` · `electron/` | React 제어 입력 로그인 화면과 Electron 창 |
| `apps/` | WinForms · WPF · WebView2 창, 글 칸이 둘인 앞 창 |
| `qt/` | Qt Widgets 창 |
| `url/` | 문서 주소를 재는 페이지(파일·localhost·iframe·속이기) |
| `probe/` | UI 자동화(COM) 도구. `Verifier.cs` 가 판단하는 코드 |
| `filler/` | exe 크기를 재려고 값 넣기와 확인만 묶은 도구 |
| `report.py` | 원자료 JSON 을 결과 표로 |
