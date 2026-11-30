'use strict';
const form = document.getElementById('login-form');
const submit = document.getElementById('login-submit');
const error = document.getElementById('login-error');
const passwordInput = document.getElementById('password');
const passwordToggle = document.getElementById('password-toggle');
let mode = 'password';

if (passwordToggle && passwordInput) {
  passwordToggle.addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = show ? 'text' : 'password';
    passwordToggle.setAttribute('aria-pressed', String(show));
    passwordToggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    passwordInput.focus();
  });
}

async function init() {
  try {
    const r = await fetch('/api/auth/info');
    if (!r.ok) throw Error('无法读取登录状态，请刷新页面重试。');
    const info = await r.json();
    mode = info.mode;
    if (mode === 'password') {
      sessionStorage.removeItem('phyxi-token');
      if (info.authenticated) {
        location.replace('/');
        return;
      }
    } else {
      document.getElementById('account-field').hidden = true;
      document.getElementById('username').required = false;
      document.getElementById('password-label').textContent = '开发访问令牌';
      passwordInput.placeholder = '输入访问令牌';
      passwordInput.autocomplete = 'off';
    }
    submit.disabled = false;
    submit.textContent = '继续登录';
    const preload = document.createElement('link');
    preload.rel = 'prefetch';
    preload.href = '/ui/vendor/react-19.3.1.js';
    document.head.append(preload);
  } catch (e) {
    error.textContent = e.message;
    submit.textContent = '暂时无法登录';
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = '正在登录…';
  error.textContent = '';
  try {
    if (mode === 'password') {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('username').value.trim(),
          password: passwordInput.value,
        }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error || '登录失败，请重试。');
    } else {
      const token = passwordInput.value.trim();
      const r = await fetch('/api/catalog', {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (!r.ok) throw Error('访问令牌无效');
      sessionStorage.setItem('phyxi-token', token);
    }
    passwordInput.value = '';
    location.replace('/');
  } catch (e) {
    passwordInput.value = '';
    error.textContent = e.message;
    submit.disabled = false;
    submit.textContent = '继续登录';
    passwordInput.focus();
  }
});

init();
