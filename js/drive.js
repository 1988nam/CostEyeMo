/**
 * CostEyeMo — Google Drive REST (OAuth Bearer 직접 호출) — 모챙이 drive.js 이식
 *   drive.file 권한 = 이 앱이 만든 파일만 접근 가능.
 *   전용 폴더 'CostEyeMo 데이터'에 원본 파일(dxf/xlsx/csv) + 검토 세션 JSON을 저장.
 */
const DriveAPI = (() => {
  'use strict';
  const API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const FOLDER_NAME = 'CostEyeMo 데이터';
  const LS_FOLDER = 'costeyemo_folder_id';

  // 매 시도 최신 토큰으로 Authorization + 401 시 1회 갱신 재시도
  async function _fetch(url, opts, _retried) {
    opts = opts || {};
    const token = Auth.getToken();
    if (!token) throw new Error('구글 로그인이 필요합니다.');
    const headers = Object.assign({}, opts.headers, { Authorization: `Bearer ${token}` });
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    if (res.status === 401 && !_retried && Auth.refreshToken) {
      try { await Auth.refreshToken(); } catch (e) { throw new Error('구글 인증 만료 — 다시 로그인해 주세요.'); }
      return _fetch(url, opts, true);
    }
    return res;
  }
  async function _json(url, opts) {
    const res = await _fetch(url, opts);
    if (!res.ok) {
      let t = ''; try { t = await res.text(); } catch (e) { /* 무시 */ }
      throw new Error(`Drive 오류 (${res.status}) ${t.replace(/\s+/g, ' ').slice(0, 200)}`);
    }
    return res.json();
  }

  /** 전용 폴더 확보 (캐시 → 이름 검색 → 생성) */
  async function ensureFolder() {
    const cached = localStorage.getItem(LS_FOLDER);
    if (cached) {
      try {
        const m = await _json(`${API}/files/${cached}?fields=id,name,trashed`);
        if (!m.trashed && m.name === FOLDER_NAME) return cached;
      } catch (e) { /* 캐시 무효 */ }
      localStorage.removeItem(LS_FOLDER);
    }
    try {
      const q = `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'me' in owners`;
      const r = await _json(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`);
      if (r.files && r.files.length) { localStorage.setItem(LS_FOLDER, r.files[0].id); return r.files[0].id; }
    } catch (e) { /* 검색 실패 → 생성 시도 */ }
    const j = await _json(`${API}/files`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
    });
    localStorage.setItem(LS_FOLDER, j.id);
    return j.id;
  }

  /** 폴더 내 파일 목록 (nameContains 필터 선택) → [{id,name,modifiedTime,size}] 최신순 */
  async function listFolder(folderId, nameContains) {
    const out = []; let pageToken = '';
    let q = `'${folderId}' in parents and trashed=false`;
    if (nameContains) q += ` and name contains '${nameContains.replace(/'/g, "\\'")}'`;
    for (let i = 0; i < 30; i++) {
      const params = new URLSearchParams({
        q, fields: 'nextPageToken, files(id,name,modifiedTime,size)',
        orderBy: 'modifiedTime desc', pageSize: '1000',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const r = await _json(`${API}/files?${params.toString()}`);
      (r.files || []).forEach(f => out.push(f));
      pageToken = r.nextPageToken || '';
      if (!pageToken) break;
    }
    return out;
  }

  async function _createFile(name, mime, parentId) {
    const j = await _json(`${API}/files`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parents: [parentId], mimeType: mime }),
    });
    return j.id;
  }
  async function _uploadMedia(fileId, blob, mime) {
    const res = await _fetch(`${UPLOAD}/files/${fileId}?uploadType=media`, {
      method: 'PATCH', headers: { 'Content-Type': mime }, body: blob,
    });
    if (!res.ok) throw new Error(`업로드 실패 (${res.status})`);
    return fileId;
  }

  /** 파일 업로드 (existingId 있으면 내용 갱신) → fileId */
  async function uploadFile(name, blob, mime, parentId, existingId) {
    const id = existingId || await _createFile(name, mime, parentId);
    return _uploadMedia(id, blob, mime || 'application/octet-stream');
  }

  /** JSON 업로드 (existingId 있으면 갱신) → fileId */
  async function uploadJSON(name, obj, parentId, existingId) {
    const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
    return uploadFile(name, blob, 'application/json', parentId, existingId);
  }

  async function downloadArrayBuffer(fileId) {
    const res = await _fetch(`${API}/files/${fileId}?alt=media`);
    if (!res.ok) throw new Error(`다운로드 실패 (${res.status})`);
    return res.arrayBuffer();
  }
  async function downloadJSON(fileId) {
    const res = await _fetch(`${API}/files/${fileId}?alt=media`);
    if (!res.ok) throw new Error(`다운로드 실패 (${res.status})`);
    return res.json();
  }

  return { ensureFolder, listFolder, uploadFile, uploadJSON, downloadArrayBuffer, downloadJSON };
})();
