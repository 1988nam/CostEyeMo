/**
 * CostEyeMo — Drive 연동 오케스트레이션
 *
 * - 업로드한 원본 파일(내역서/도면/기준단가)을 Drive 'CostEyeMo 데이터' 폴더에 자동 보관
 *   (로그인 전이면 보류했다가 로그인·저장 시점에 업로드)
 * - 검토 세션(항목·매핑·수량·기준단가·판정)을 JSON으로 저장/복원 — 감사 추적의 원본 보존
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const KINDS = { excel: 'file-excel', dxf: 'file-dxf', refcsv: 'file-refcsv' };
  const MIMES = {
    excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    dxf: 'image/vnd.dxf',
    refcsv: 'text/csv',
  };

  const DS = {
    files: {},      // kind → {file, name, id, uploaded}
    sessionId: null,
    sessionName: '',
  };

  function status(msg, isErr) {
    const el = $('gstatus');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = isErr ? 'var(--bad)' : 'var(--muted)';
  }

  function stamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  async function uploadKind(kind) {
    const rec = DS.files[kind];
    if (!rec || rec.uploaded || !Auth.isLoggedIn()) return;
    const folder = await DriveAPI.ensureFolder();
    status(`☁ ${rec.name} 업로드 중…`);
    rec.id = await DriveAPI.uploadFile(
      `${stamp()}__${kind}__${rec.name}`,
      rec.file, MIMES[kind] || 'application/octet-stream', folder, rec.id);
    rec.uploaded = true;
    status(`☁ ${rec.name} 업로드 완료`);
  }

  async function uploadPending() {
    for (const kind of Object.keys(DS.files)) {
      try { await uploadKind(kind); }
      catch (e) { console.warn(e); status(`업로드 실패: ${e.message}`, true); }
    }
  }

  /** 입력 파일 SHA-256 — 판정 CSV·세션의 감사 추적 필드 (DESIGN §8-5) */
  async function fileSha256(f) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
      return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return null; }
  }

  // 파일 입력에 보조 리스너 — 기존 파싱 로직과 독립적으로 원본을 Drive에 보관 + 해시 기록
  for (const [kind, inputId] of Object.entries(KINDS)) {
    const el = $(inputId);
    if (!el) continue;
    el.addEventListener('change', ev => {
      const f = ev.target.files[0];
      if (!f) return;
      DS.files[kind] = { file: f, name: f.name, id: DS.files[kind] && DS.files[kind].id, uploaded: false };
      fileSha256(f).then(hash => {
        const S = window.CosteyemoApp && CosteyemoApp.state;
        if (S) {
          S.fileMeta = S.fileMeta || {};
          S.fileMeta[kind] = { name: f.name, sha256: hash };
        }
        if (DS.files[kind]) DS.files[kind].sha256 = hash;
      });
      uploadKind(kind).catch(e => { console.warn(e); status(`업로드 보류(로그인 필요): ${f.name}`, false); });
    });
  }

  // ── 세션 저장 ─────────────────────────────────────────────────────
  async function saveSession() {
    const App = window.CosteyemoApp;
    const S = App.state;
    if (!S.items.length && !(S.takeoff || []).length) {
      alert('저장할 검토가 없습니다. 내역서 또는 도면을 먼저 업로드하세요.');
      return;
    }
    if (!Auth.isLoggedIn()) { Auth.login(); return; }

    const suggested = DS.sessionName ||
      (DS.files.dxf && DS.files.dxf.name.replace(/\.dxf$/i, '')) ||
      (DS.files.excel && DS.files.excel.name.replace(/\.(xlsx|xls)$/i, '')) || stamp();
    const name = prompt('검토 세션 이름', suggested);
    if (!name) return;
    DS.sessionName = name.trim();

    try {
      status('☁ 세션 저장 중…');
      await uploadPending();
      const folder = await DriveAPI.ensureFolder();
      const c = CosteyemoConfig.get();
      const data = {
        v: 1,
        app: 'costeyemo',
        name: DS.sessionName,
        savedAt: new Date().toISOString(),
        drawingUnit: S.drawingUnit,
        items: S.items,
        takeoff: S.takeoff,
        mappings: S.mappings,
        quantities: S.quantities,
        refPrices: App.collectRefPrices(),
        verdicts: S.verdicts,
        bands: { ok: c.BAND_OK, warn: c.BAND_WARN },
        files: Object.fromEntries(Object.entries(DS.files)
          .filter(([, r]) => r.id)
          .map(([k, r]) => [k, { id: r.id, name: r.name, sha256: r.sha256 || null }])),
      };
      DS.sessionId = await DriveAPI.uploadJSON(
        `검토_${DS.sessionName}.costeyemo.json`, data, folder, DS.sessionId);
      status(`☁ 저장 완료: 검토_${DS.sessionName}`);
    } catch (e) {
      console.error(e);
      status(`저장 실패: ${e.message}`, true);
      alert('Drive 저장 실패: ' + e.message);
    }
  }

  // ── 검토이력 모달 ─────────────────────────────────────────────────
  async function openHistory() {
    if (!Auth.isLoggedIn()) { Auth.login(); return; }
    let files;
    try {
      status('☁ 이력 조회 중…');
      const folder = await DriveAPI.ensureFolder();
      files = (await DriveAPI.listFolder(folder, '.costeyemo.json'))
        .filter(f => f.name.endsWith('.costeyemo.json'));
      status('');
    } catch (e) { status(`이력 조회 실패: ${e.message}`, true); return; }

    const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal wide">
        <h2>☁ 검토 이력 (Google Drive)</h2>
        ${files.length ? `<div class="table-wrap"><table>
          <tr><th>세션</th><th>저장 시각</th><th></th></tr>
          ${files.map((f, i) => `<tr>
            <td>${esc(f.name.replace(/^검토_|\.costeyemo\.json$/g, ''))}</td>
            <td>${esc((f.modifiedTime || '').replace('T', ' ').slice(0, 16))}</td>
            <td><button class="btn" data-load="${i}">열기</button></td>
          </tr>`).join('')}
        </table></div>` : '<p class="muted">저장된 검토 세션이 없습니다.</p>'}
        <div class="modal-actions"><button class="btn" data-act="cancel">닫기</button></div>
      </div>`;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', async ev => {
      const act = ev.target.getAttribute && ev.target.getAttribute('data-act');
      if (ev.target === overlay || act === 'cancel') { overlay.remove(); return; }
      const idx = ev.target.getAttribute && ev.target.getAttribute('data-load');
      if (idx == null) return;
      const f = files[parseInt(idx, 10)];
      overlay.remove();
      try {
        status(`☁ ${f.name} 불러오는 중…`);
        const data = await DriveAPI.downloadJSON(f.id);
        let dxfBuf = null;
        if (data.files && data.files.dxf && data.files.dxf.id) {
          status(`☁ 도면(${data.files.dxf.name}) 다운로드 중…`);
          dxfBuf = await DriveAPI.downloadArrayBuffer(data.files.dxf.id);
        }
        // 복원 세션 정보 이어받기 (다시 저장하면 같은 세션 갱신)
        DS.sessionId = f.id;
        DS.sessionName = data.name || '';
        DS.files = {};
        for (const [k, r] of Object.entries(data.files || {})) {
          DS.files[k] = { file: null, name: r.name, id: r.id, uploaded: true };
        }
        await window.CosteyemoApp.restoreSession(data, dxfBuf);
        status(`☁ 복원 완료: ${data.name}` + (dxfBuf ? '' : ' (도면 없음 — 수량 재측정 불가)'));
      } catch (e) {
        console.error(e);
        status(`복원 실패: ${e.message}`, true);
        alert('복원 실패: ' + e.message);
      }
    });
  }

  // ── 헤더 버튼 와이어링 ────────────────────────────────────────────
  function refreshButtons() {
    const on = Auth.isLoggedIn();
    $('btn-glogin').textContent = on ? 'Google 로그아웃' : 'Google 로그인';
    $('btn-history').style.display = on ? '' : 'none';
    $('btn-save-drive').style.display = on ? '' : 'none';
  }

  $('btn-glogin').addEventListener('click', () => {
    if (Auth.isLoggedIn()) { Auth.logout(); }
    else Auth.login();
  });
  $('btn-history').addEventListener('click', openHistory);
  $('btn-save-drive').addEventListener('click', saveSession);

  Auth.onLogin(() => {
    refreshButtons();
    status('☁ Google 연결됨');
    uploadPending();
  });
  Auth.onLogout(() => { refreshButtons(); status('로그아웃됨'); });
  refreshButtons();
})();
