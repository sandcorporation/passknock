const $ = (id) => document.getElementById(id);
const show = (value) => ($('result').textContent = value ? JSON.stringify(value, null, 1) : '');

chrome.storage.local.get('lastResult').then(({ lastResult }) => show(lastResult));

chrome.storage.onChanged.addListener(({ lastResult }) => lastResult && show(lastResult.newValue));

$('start').addEventListener('click', () => {
  $('result').textContent = '진행 중';
  const options = { url: $('url').value, holdMs: $('hold').checked ? 60000 : 0, surface: $('surface').value };
  chrome.runtime.sendMessage({ type: 'login', options }).then(show);
});
