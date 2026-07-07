/**
 * CostEyeMo — Google OAuth (GIS 토큰 클라이언트, 서버리스) — 모챙이 auth.js 이식
 *   스코프 drive.file(앱이 만든 파일만). 토큰은 localStorage 캐시 + 자동 갱신.
 *   gapi 없이 GIS만 사용 — Drive 호출은 전부 OAuth Bearer REST 직접.
 *   CLIENT_ID는 설정 모달(⚙)의 GOOGLE_CLIENT_ID (BYO — Google Cloud OAuth 클라이언트,
 *   승인된 자바스크립트 원본에 http://localhost:5173 및 배포 도메인 등록 필요).
 */
const Auth = (() => {
  'use strict';
  const LS_TOKEN = 'costeyemo_access_token';
  const LS_EXPIRY = 'costeyemo_token_expiry';

  let accessToken = null;
  let tokenClient = null;
  let onLoginCallback = null;
  let onLogoutCallback = null;
  let gisInited = false;
  let _refreshTimer = null;
  let _refreshTimeout = null;
  let _silentAttempted = false;
  let _loggedIn = false;
  let _loginFired = false;
  let _waiters = [];

  function _clientId() {
    const c = (window.CosteyemoConfig && window.CosteyemoConfig.get()) || {};
    return c.GOOGLE_CLIENT_ID || '';
  }
  function _settle(err, token) {
    if (_refreshTimeout) { clearTimeout(_refreshTimeout); _refreshTimeout = null; }
    const ws = _waiters; _waiters = [];
    ws.forEach(w => { try { err ? w.reject(err) : w.resolve(token); } catch (e) { /* 무시 */ } });
  }
  function _fireLogin() {
    if (_loginFired) return;
    _loginFired = true;
    if (onLoginCallback) { try { onLoginCallback(); } catch (e) { console.error('[Auth] onLogin 콜백 오류:', e); } }
  }

  // 즉시 토큰 갱신(프로미스). 동시 호출은 한 번으로 합쳐지고, 응답 없으면 10초 뒤 reject.
  function refreshToken() {
    return new Promise((resolve, reject) => {
      if (!tokenClient) return reject(new Error('구글 로그인 준비 안 됨 — GOOGLE_CLIENT_ID를 먼저 설정하세요.'));
      _waiters.push({ resolve, reject });
      if (_waiters.length > 1) return;
      _refreshTimeout = setTimeout(() => { _refreshTimeout = null; _settle(new Error('토큰 갱신 시간 초과(10초)')); }, 10000);
      try { tokenClient.requestAccessToken({ prompt: '' }); }
      catch (e) { _settle(e); }
    });
  }
  function ensureFreshToken(minRemainMs) {
    const exp = parseInt(localStorage.getItem(LS_EXPIRY) || '0', 10);
    if (accessToken && exp && exp - Date.now() > (minRemainMs || 60 * 1000)) return Promise.resolve(accessToken);
    return refreshToken();
  }
  function _scheduleRefresh(expiryMs) {
    if (_refreshTimer) clearTimeout(_refreshTimer);
    const delay = expiryMs - Date.now() - 5 * 60 * 1000;
    if (delay < 30 * 1000) return; // 임박/만료는 온디맨드 처리 (루프 방지)
    _refreshTimer = setTimeout(() => {
      if (tokenClient && _loggedIn) { try { tokenClient.requestAccessToken({ prompt: '' }); } catch (e) { /* 무시 */ } }
    }, delay);
  }

  function initGis() {
    const cid = _clientId();
    if (!cid) { console.warn('[Auth] GOOGLE_CLIENT_ID 미설정 — GIS 초기화 유예.'); return false; }
    if (typeof google === 'undefined' || !(google.accounts && google.accounts.oauth2)) {
      console.warn('[Auth] GIS 스크립트 미로드.'); return false;
    }
    try {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: cid,
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: (resp) => {
          if (resp.error !== undefined) { _settle(new Error('토큰 발급 실패: ' + resp.error)); return; }
          accessToken = resp.access_token;
          const expiry = Date.now() + (resp.expires_in || 3600) * 1000;
          localStorage.setItem(LS_TOKEN, accessToken);
          localStorage.setItem(LS_EXPIRY, String(expiry));
          _scheduleRefresh(expiry);
          _settle(null, accessToken);
          if (!_loggedIn) { _loggedIn = true; _fireLogin(); }
        },
        error_callback: (err) => {
          _silentAttempted = false;
          _settle(new Error('토큰 발급 실패: ' + ((err && err.type) || 'unknown')));
        },
      });
    } catch (e) { console.error('[Auth] initTokenClient 실패:', e); tokenClient = null; return false; }
    gisInited = true;
    _tryLocal();
    return true;
  }

  function _tryLocal() {
    if (!gisInited || _loggedIn) return;
    try {
      const stored = localStorage.getItem(LS_TOKEN);
      const expiry = parseInt(localStorage.getItem(LS_EXPIRY) || '0', 10);
      if (stored && expiry > Date.now()) {
        accessToken = stored; _scheduleRefresh(expiry); _loggedIn = true;
        _fireLogin();
        return;
      }
      localStorage.removeItem(LS_TOKEN); localStorage.removeItem(LS_EXPIRY);
      if (tokenClient && !_silentAttempted) {
        _silentAttempted = true;
        try { tokenClient.requestAccessToken({ prompt: '' }); } catch (e) { _silentAttempted = false; }
      }
    } catch (e) { console.error('[Auth] 로컬 로그인 시도 에러:', e); }
  }

  function login() {
    if (!tokenClient && !initGis()) {
      alert('Google CLIENT_ID가 없거나 GIS 로드 전입니다. ⚙ 설정에서 GOOGLE_CLIENT_ID를 입력하세요.\n(로그인은 http://localhost 등 http(s) 원본에서만 동작 — file:// 직접 열기는 불가)');
      return;
    }
    tokenClient.requestAccessToken({ prompt: 'consent' });
  }
  function logout() {
    if (_refreshTimer) { clearTimeout(_refreshTimer); _refreshTimer = null; }
    if (accessToken) { try { google.accounts.oauth2.revoke(accessToken, () => {}); } catch (e) { /* 무시 */ } }
    accessToken = null; _loggedIn = false; _loginFired = false; _silentAttempted = false;
    localStorage.removeItem(LS_TOKEN); localStorage.removeItem(LS_EXPIRY);
    if (onLogoutCallback) { try { onLogoutCallback(); } catch (e) { /* 무시 */ } }
  }

  function onLogin(cb) { onLoginCallback = cb; if (_loggedIn) _fireLogin(); else _tryLocal(); }
  function onLogout(cb) { onLogoutCallback = cb; }
  function isLoggedIn() { return !!accessToken; }
  function getToken() { return accessToken; }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !_loggedIn) return;
    const exp = parseInt(localStorage.getItem(LS_EXPIRY) || '0', 10);
    if (!exp || exp - Date.now() < 5 * 60 * 1000) refreshToken().catch(() => {});
  });

  return { initGis, login, logout, onLogin, onLogout, isLoggedIn, getToken, refreshToken, ensureFreshToken };
})();

function gisLoaded() { try { Auth.initGis(); } catch (e) { console.warn(e); } }
