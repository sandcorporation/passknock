// Electron 과 WebView2 가 같이 쓰는 로그인 화면. 제어 입력이라 React 상태와 DOM 값을 따로 보고한다.
import { useEffect, useRef, useState, version } from 'react';
import { createRoot } from 'react-dom/client';

function report(message) {
  const line = JSON.stringify(message);
  if (window.chrome?.webview) window.chrome.webview.postMessage(line);
  else window.desktopHost.report(line);
}

function Login() {
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const idRef = useRef(null);
  const passwordRef = useRef(null);
  // 화면이 실제로 받은 keydown 수. 값이 비었을 때 키가 어디로 갔는지 가른다.
  const keys = useRef({ id: 0, pw: 0, other: 0 });

  useEffect(() => {
    const count = (event) => {
      if (event.target === idRef.current) keys.current.id += 1;
      else if (event.target === passwordRef.current) keys.current.pw += 1;
      else keys.current.other += 1;
    };
    document.addEventListener('keydown', count, true);
    return () => document.removeEventListener('keydown', count, true);
  }, []);

  useEffect(() => {
    report({ type: 'ready', react: version, userAgent: navigator.userAgent });
  }, []);
  // 상태에 들어온 글자 수. 도구가 다음 동작을 언제 할지 정하는 데만 쓴다.
  useEffect(() => {
    report({ type: 'live', id: id.length, pw: password.length });
  }, [id, password]);

  const submit = (event) => {
    event.preventDefault();
    report({
      type: 'submit',
      state: { id, pw: password },
      dom: { id: idRef.current.value, pw: passwordRef.current.value },
      keys: keys.current,
    });
  };

  return (
    <form onSubmit={submit}>
      <input ref={idRef} aria-label="User ID" autoComplete="off" value={id} onChange={(e) => setId(e.target.value)} />
      <input
        ref={passwordRef}
        aria-label="Password"
        type="password"
        autoComplete="off"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button type="submit">Sign in</button>
    </form>
  );
}

createRoot(document.getElementById('root')).render(<Login />);
