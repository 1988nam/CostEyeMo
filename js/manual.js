/**
 * CostEyeMo — 📖 설명서 뷰어
 * README.md를 fetch해 marked(벤더링)로 렌더링. http(s) 환경 전용 —
 * file:// 직접 열기에서는 fetch가 막히므로 안내만 표시.
 */
(function (root) {
  'use strict';

  let cached = null;

  async function open() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal wide manual">
        <h2>📖 CostEyeMo 설명서</h2>
        <div class="md-body" id="manual-body"><p class="muted">불러오는 중…</p></div>
        <div class="modal-actions"><button class="btn" data-act="cancel">닫기</button></div>
      </div>`;
    overlay.addEventListener('click', ev => {
      const act = ev.target.getAttribute && ev.target.getAttribute('data-act');
      if (ev.target === overlay || act === 'cancel') overlay.remove();
    });
    document.body.appendChild(overlay);
    const body = overlay.querySelector('#manual-body');

    try {
      if (!cached) {
        const res = await fetch('README.md', { cache: 'no-cache' });
        if (!res.ok) throw new Error(`README.md 로드 실패 (${res.status})`);
        cached = await res.text();
      }
      if (!root.marked) throw new Error('마크다운 렌더러(vendor/marked.min.js) 미로드');
      body.innerHTML = root.marked.parse(cached);
      // 문서 내 상대 링크(.md 등)는 새 탭으로
      body.querySelectorAll('a[href]').forEach(a => {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener');
      });
      // 목차 앵커 이동이 모달 내부 스크롤로 동작하도록 보정
      body.querySelectorAll('a[href^="#"]').forEach(a => {
        a.removeAttribute('target');
        a.addEventListener('click', ev => {
          ev.preventDefault();
          const id = decodeURIComponent(a.getAttribute('href').slice(1));
          const el = body.querySelector(`[id="${id}"]`) ||
            Array.from(body.querySelectorAll('h1,h2,h3')).find(h => h.textContent.trim().startsWith(id.replace(/-/g, ' ').slice(0, 4)));
          if (el) el.scrollIntoView({ behavior: 'smooth' });
        });
      });
    } catch (e) {
      body.innerHTML = `<p class="warn-box">설명서를 불러오지 못했습니다: ${String(e.message)
        .replace(/</g, '&lt;')}<br>파일을 직접 열었다면(file://) 배포 사이트나 npm run serve 환경에서 열어주세요.
        원문: 저장소의 README.md</p>`;
    }
  }

  root.Manual = { open };
})(window);
