/**
 * CostEyeMo — 설정 모달 (모챙이 config_modal.js 패턴)
 * localStorage('costeyemo.config') > window.COSTEYEMO_CONFIG(js/config.js) > COSTEYEMO_DEFAULTS
 */
(function (root) {
  'use strict';

  const LS_KEY = 'costeyemo.config';

  function get() {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { /* 무시 */ }
    return Object.assign({}, root.COSTEYEMO_DEFAULTS || {}, root.COSTEYEMO_CONFIG || {}, stored);
  }

  function save(patch) {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { /* 무시 */ }
    localStorage.setItem(LS_KEY, JSON.stringify(Object.assign(stored, patch)));
  }

  const FIELDS = [
    { key: 'GEMINI_API_KEY', label: 'Gemini API 키 (선택 — AI 매핑 제안용)', type: 'password' },
    { key: 'GEMINI_MODEL', label: 'Gemini 모델', type: 'text' },
    { key: 'GOOGLE_CLIENT_ID', label: 'Google OAuth Client ID (선택 — Drive 저장/이력)', type: 'text' },
    { key: 'BAND_OK', label: '적정 밴드 ±%', type: 'number' },
    { key: 'BAND_WARN', label: '검토요망 밴드 ±%', type: 'number' },
    { key: 'WORKER_BASE', label: 'Worker URL (Phase 1.5)', type: 'text' },
  ];

  function open() {
    const c = get();
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal">
        <h2>⚙ 설정</h2>
        <p class="muted">키는 이 브라우저 localStorage에만 저장됩니다 (BYO-key).</p>
        ${FIELDS.map(f => `
          <label class="cfg-label">${f.label}
            <input type="${f.type}" data-key="${f.key}" value="${c[f.key] == null ? '' : String(c[f.key]).replace(/"/g, '&quot;')}">
          </label>`).join('')}
        <div class="modal-actions">
          <button class="btn" data-act="cancel">닫기</button>
          <button class="btn primary" data-act="save">저장</button>
        </div>
      </div>`;
    overlay.addEventListener('click', ev => {
      const act = ev.target.getAttribute && ev.target.getAttribute('data-act');
      if (ev.target === overlay || act === 'cancel') { overlay.remove(); return; }
      if (act === 'save') {
        const patch = {};
        overlay.querySelectorAll('input[data-key]').forEach(inp => {
          const k = inp.getAttribute('data-key');
          patch[k] = inp.type === 'number' ? parseFloat(inp.value) || 0 : inp.value.trim();
        });
        // 판정 밴드 무결성: 0 이하·역전(ok≥warn) 상태로 저장되면 판정이 왜곡된다
        if (!(patch.BAND_OK > 0 && patch.BAND_WARN > patch.BAND_OK)) {
          alert(`판정 밴드가 올바르지 않습니다 (적정 ${patch.BAND_OK}% / 검토요망 ${patch.BAND_WARN}%).\n조건: 0 < 적정밴드 < 검토요망밴드. 기본값(5/15)으로 되돌립니다.`);
          patch.BAND_OK = 5;
          patch.BAND_WARN = 15;
        }
        save(patch);
        overlay.remove();
        if (root.CosteyemoApp && root.CosteyemoApp.onConfigChange) root.CosteyemoApp.onConfigChange();
      }
    });
    document.body.appendChild(overlay);
  }

  root.CosteyemoConfig = { get, save, open };
})(window);
