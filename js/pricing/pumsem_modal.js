/**
 * CostEyeMo — 표준품셈 조회·일위대가 계산 모달 (④ 기준단가 단계)
 *
 * 데이터: window.PUMSEM_DB (data/pumsem/pumsem_db.js — ETL 자동생성, 검수 전 초안)
 *        window.LABOR_RATES (data/labor_rates.js — 시중노임단가)
 * 계산은 Ilwi 엔진(결정적)이 수행. 노임 미입력 직종이 있으면 적용 버튼이 비활성화된다.
 */
(function (root) {
  'use strict';

  const esc = s => (s == null ? '' : String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
  const fmt = n => (n == null ? '—' : Number(n).toLocaleString('ko-KR', { maximumFractionDigits: 1 }));

  function open(item, onApply) {
    const db = root.PUMSEM_DB;
    const rates = root.LABOR_RATES || { meta: {}, rates: {} };
    if (!db) {
      alert('품셈 DB가 없습니다. 먼저 실행: node tools/pumsem-etl/etl.js');
      return;
    }
    const rateCount = Object.keys(rates.rates || {}).length;

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal wide">
        <h2>📖 표준품셈 조회 — ${esc(item.name)} ${esc(item.spec)}</h2>
        <p class="warn-box">⚠ ${esc(db.meta.note)}<br>
          노임단가: ${rates.meta.period ? esc(rates.meta.period) + (rates.meta.verified ? ' (검증됨)' : ' (미검증)') : '미입력'}
          — 등록 직종 ${rateCount}개 (data/labor_rates.js)</p>
        <div class="row">
          <input type="text" id="pum-q" style="flex:1" placeholder="품명 키워드" value="${esc(item.name)}">
          <select id="pum-part">
            <option value="">전 부문</option>
            ${['공통부문', '토목부문', '건축부문', '기계설비부문', '유지관리부문']
              .map(p => `<option value="${p}">${p}</option>`).join('')}
          </select>
          <button class="btn" id="pum-search">검색</button>
        </div>
        <div id="pum-results" class="table-wrap" style="max-height:180px;overflow-y:auto"></div>
        <div id="pum-detail"></div>
        <div class="modal-actions">
          <button class="btn" data-act="cancel">닫기</button>
          <button class="btn primary" id="pum-apply" disabled>기준단가로 적용</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const $q = overlay.querySelector('#pum-q');
    const $part = overlay.querySelector('#pum-part');
    const $results = overlay.querySelector('#pum-results');
    const $detail = overlay.querySelector('#pum-detail');
    const $apply = overlay.querySelector('#pum-apply');
    let selected = null, lastCalc = null;

    function runSearch() {
      const hits = root.Ilwi.search(db, $q.value, { part: $part.value || null });
      if (!hits.length) {
        $results.innerHTML = '<p class="muted">검색 결과 없음 — 개정안 PDF에는 개정 항목만 수록되어 있습니다 (전체 품셈 원문 확보 시 확대)</p>';
        return;
      }
      $results.innerHTML = `<p class="muted">⚠ 개정안 PDF는 같은 코드가 현행(구)/개정 두 벌(v1·v2)로 수록됩니다 —
        개정이력 태그와 PDF 쪽번호로 <b>2026 적용본인지 원문 확인 후</b> 선택하세요.</p>
      <table>
        <tr><th>코드</th><th>품명</th><th>부문</th><th>기준</th><th>v</th><th>개정이력</th><th>PDF쪽</th><th>인력</th><th>검수</th></tr>
        ${hits.map((h, i) => `<tr data-i="${i}" style="cursor:pointer">
          <td>${esc(h.code)}</td><td>${esc(h.title)}</td><td>${esc(h.part)}</td>
          <td>${esc(h.basis || '?')}</td><td>${h.variant}</td>
          <td class="muted">${esc((h.tags || []).join(' '))}</td>
          <td>${h.page || ''}</td>
          <td class="muted">${esc(h.labor.map(l => l.trade).join(','))}</td>
          <td>${h.needsReview ? '⚠' : '✓'}</td>
        </tr>`).join('')}
      </table>`;
      $results.querySelectorAll('tr[data-i]').forEach(tr => {
        tr.addEventListener('click', () => {
          selected = hits[parseInt(tr.getAttribute('data-i'), 10)];
          renderDetail();
        });
      });
    }

    function renderDetail() {
      if (!selected) return;
      const maxCols = Math.max(1, ...selected.labor.map(l => (l.values || []).length));
      $detail.innerHTML = `
        <h3 style="margin:12px 0 6px">${esc(selected.code)} ${esc(selected.title)}
          <span class="muted">(${esc(selected.basis || '기준미상')} · ${esc(selected.chapter)} · PDF p.${selected.page})</span></h3>
        <div class="row">
          ${maxCols > 1 ? `<label class="muted">적용 열(규격 구간):
            <select id="pum-col">${Array.from({ length: maxCols }, (_, c) =>
              `<option value="${c}">${c + 1}열</option>`).join('')}</select></label>` : ''}
          <label class="muted">재료비(선택, 물가지 단가):
            <input type="number" id="pum-mat" style="width:110px" placeholder="0"></label>
          <button class="btn" id="pum-calc">일위대가 계산</button>
        </div>
        <div id="pum-breakdown"></div>`;
      $apply.disabled = true;
      lastCalc = null;
      $detail.querySelector('#pum-calc').addEventListener('click', calc);
    }

    function calc() {
      const colSel = $detail.querySelector('#pum-col');
      const matEl = $detail.querySelector('#pum-mat');
      const res = root.Ilwi.compute(selected, rates, {
        columnIndex: colSel ? parseInt(colSel.value, 10) : 0,
        materialPrice: matEl && matEl.value !== '' ? parseFloat(matEl.value) : null,
      });
      lastCalc = res;
      const bd = $detail.querySelector('#pum-breakdown');
      const rows = res.breakdown.map(b => `<tr>
        <td>${esc(b.trade)}</td><td>${esc(b.spec)}</td>
        <td class="num">${fmt(b.qty)}</td>
        <td class="num">${b.rate == null ? '<span class="badge v-근거부족">노임 미입력</span>' : fmt(b.rate)}</td>
        <td class="num">${fmt(b.cost)}</td>
      </tr>`).join('');
      bd.innerHTML = `
        <div class="table-wrap"><table>
          <tr><th>직종</th><th>규격</th><th>품(인)</th><th>노임(원/일)</th><th>노무비(원)</th></tr>
          ${rows}
          <tr><th colspan="4">노무비 계</th><td class="num">${fmt(res.laborCost)}</td></tr>
          <tr><th colspan="4">경비${selected.expenseRule ? ` (인력품의 ${selected.expenseRule.pct}%)` : ' <span class="badge v-근거부족">경비율 미추출 — 0 적용</span>'}</th><td class="num">${fmt(res.expense)}</td></tr>
          <tr><th colspan="4">재료비${res.materialMissing ? ' <span class="badge v-검토요망">미포함 — 자재 품목이면 과다 오판 위험</span>' : ''}</th><td class="num">${fmt(res.materialPrice)}</td></tr>
          <tr><th colspan="4">합계 (${esc(selected.basis || '')})</th><td class="num"><b>${fmt(res.total)}</b></td></tr>
          ${res.basisInfo && res.basisInfo.qty !== 1 ? `<tr><th colspan="4">단위수량 환산 (÷${res.basisInfo.qty} → ${esc(res.basisInfo.unit)}당)</th><td class="num"><b>${fmt(res.total / res.basisInfo.qty)}</b></td></tr>` : ''}
        </table></div>
        ${res.ok ? '' : `<p class="warn-box">단가 재구성 불가 (근거부족):<br>${
          esc([...res.reasons, ...res.missingRates.map(t => `${t}: 노임단가 미입력`)].join(' / '))}</p>`}`;
      $apply.disabled = !res.ok;
    }

    $apply.addEventListener('click', () => {
      if (!lastCalc || !lastCalc.ok) return;

      // 기준수량 환산: "10m당" 합계를 그대로 m당 단가로 쓰면 10배 오적용 (적대적 리뷰 반영)
      const bi = lastCalc.basisInfo;
      let per = lastCalc.total;
      let basisNote = selected.basis || '기준미상';
      const warns = [];
      if (bi) {
        if (bi.qty !== 1) {
          per = lastCalc.total / bi.qty;
          basisNote = `${selected.basis}→${bi.unit}당 환산(÷${bi.qty})`;
        }
        if (item.unitCode && bi.unit !== item.unitCode) {
          warns.push(`단위 불일치: 품셈 기준(${bi.unit}) ≠ 내역 단위(${item.unitCode})`);
        }
      } else {
        warns.push(`기준 "${basisNote}" 해석 불가 — 단위수량 환산 없이 적용됨`);
      }
      if (lastCalc.materialMissing) warns.push('재료비 미포함(노무비+경비만) — 자재 포함 제출단가와 비교 시 과다 오판 위험');
      if (lastCalc.expenseRuleMissing) warns.push('경비율 미추출 — 경비 0원 계산');
      warns.push(`품셈 검수 전 초안 · v${selected.variant}(PDF p.${selected.page}) — 2026 적용본인지 원문 확인 필요`);
      if (!rates.meta.verified) warns.push('노임단가 미검증(원문 대조 전)');

      const go = confirm(
        `기준단가 적용 전 확인사항:\n\n- ${warns.join('\n- ')}\n\n` +
        `적용 기준단가: ${Math.round(per).toLocaleString('ko-KR')}원 / ${item.unitCode || item.unit || '?'}\n계속하시겠습니까?`);
      if (!go) return;

      const src = `표준품셈(초안) ${selected.code} v${selected.variant} ${basisNote}` +
        (lastCalc.columnIndex ? ` ${lastCalc.columnIndex + 1}열` : '') +
        (rates.meta.period ? ` × 노임 ${rates.meta.period}` : ' × 노임(기간미상)') +
        (lastCalc.materialMissing ? ' [재료비 미포함]' : ' + 재료비');
      onApply(Math.round(per), src);
      overlay.remove();
    });

    overlay.addEventListener('click', ev => {
      const act = ev.target.getAttribute && ev.target.getAttribute('data-act');
      if (ev.target === overlay || act === 'cancel') overlay.remove();
    });
    overlay.querySelector('#pum-search').addEventListener('click', runSearch);
    $q.addEventListener('keydown', ev => { if (ev.key === 'Enter') runSearch(); });

    runSearch();
  }

  root.PumsemModal = { open };
})(window);
