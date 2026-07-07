/**
 * CostEyeMo — 일위대가 재구성 엔진 (결정적)
 *
 * 표준품셈 품(인력) × 시중노임단가 → 노무비 + 경비(품셈 명기 요율) 산출.
 * 재료비는 물가지 단가를 별도 입력받아 합산한다 (품셈 표에는 인력품만 있음).
 *
 * 원칙: 노임단가가 없는 직종은 절대 추정하지 않는다 → missingRates 로 반환,
 *       하나라도 빠지면 ok=false (근거부족 처리).
 */
(function (root) {
  'use strict';

  /** 수량 기준(㎡당/m당/개당…)이 아닌 표(일당=작업조 기준)는 단가 재구성 불가 */
  function isPerQuantityBasis(basis) {
    return !!basis && basis !== '일당' && /당$/.test(basis);
  }

  /**
   * 기준 문자열 해석: "10m당" → {qty:10, unit:'m'}, "㎡당" → {qty:1, unit:'m2'}.
   * 환산 없이 "10m당" 합계를 m당 단가로 쓰면 10배 오적용된다 (적대적 리뷰 #1).
   */
  const BASIS_UNITS = {
    '㎡': 'm2', 'm2': 'm2', '㎥': 'm3', 'm3': 'm3', 'm': 'm', 'M': 'm',
    '개': 'ea', '개소': 'ea', '공': 'ea', '본': 'ea', '매': 'ea', '조': 'ea', '대': 'ea',
    'ton': 'ton', 't': 'ton', '톤': 'ton', 'kg': 'kg', '식': 'ls', '회': '회', '열': '열',
  };
  function parseBasis(basis) {
    if (!basis) return null;
    const m = String(basis).trim().match(/^([\d.]*)\s*(.+?)\s*당$/);
    if (!m) return null;
    const qty = m[1] ? parseFloat(m[1]) : 1;
    const rawUnit = m[2].trim();
    const unit = BASIS_UNITS[rawUnit] || BASIS_UNITS[rawUnit.toLowerCase()] || rawUnit.toLowerCase();
    if (!Number.isFinite(qty) || qty <= 0) return null;
    return { qty, unit, raw: basis };
  }

  /**
   * @param record     품셈 레코드 (pumsem_draft.json 형식)
   * @param laborRates {rates: {직종: 원/일}, meta: {period, source}}
   * @param opts       {columnIndex: 다열 표에서 사용할 열(기본 0), materialPrice: 재료비(선택)}
   * @returns {ok, laborCost, expense, materialPrice, total, breakdown[], missingRates[], reasons[]}
   */
  function compute(record, laborRates, opts) {
    const o = opts || {};
    const col = o.columnIndex || 0;
    const rates = (laborRates && laborRates.rates) || {};
    const out = {
      ok: false,
      laborCost: 0,
      expense: 0,
      materialPrice: o.materialPrice != null ? o.materialPrice : null,
      total: null,
      breakdown: [],
      missingRates: [],
      reasons: [],
      basis: record.basis || null,
      columnIndex: col,
    };

    if (!isPerQuantityBasis(record.basis)) {
      out.reasons.push(`수량 기준 표가 아님 (${record.basis || '기준 미상'}) — 작업조(일당) 표는 시공량 없이 단가화 불가`);
      return out;
    }

    for (const L of record.labor) {
      if (!L.values || L.values.length === 0) {
        out.reasons.push(`${L.trade}: 품 수치 미해석 (검수 필요: "${L.raw}")`);
        continue;
      }
      // 행별 열 수 불일치 시 마지막 열로 눌러 맞추면 서로 다른 규격 구간이 섞인다 — 근거부족 처리
      if (col >= L.values.length && L.values.length > 1) {
        out.reasons.push(`${L.trade}: 선택한 열(${col + 1})이 이 행의 열 수(${L.values.length})를 초과 — 규격 구간 혼합 위험`);
        continue;
      }
      const qty = L.values[Math.min(col, L.values.length - 1)];
      const rate = rates[L.trade];
      if (rate == null) {
        out.missingRates.push(L.trade);
        out.breakdown.push({ trade: L.trade, spec: L.spec, qty, rate: null, cost: null });
        continue;
      }
      const cost = qty * rate;
      out.laborCost += cost;
      out.breakdown.push({ trade: L.trade, spec: L.spec, qty, rate, cost });
    }

    if (out.missingRates.length || out.reasons.length) {
      // 하나라도 근거가 빠지면 단가를 만들지 않는다
      return out;
    }

    if (record.expenseRule && record.expenseRule.type === 'laborPct') {
      out.expense = out.laborCost * record.expenseRule.pct / 100;
    } else {
      out.expenseRuleMissing = true; // 경비율 미추출 — 0으로 계산됨을 표시
    }
    out.materialMissing = out.materialPrice == null; // 재료비 미포함 기준단가 — 비교 시 왜곡 주의
    out.basisInfo = parseBasis(record.basis);
    out.total = out.laborCost + out.expense + (out.materialPrice || 0);
    out.ok = true;
    return out;
  }

  /** 품셈 DB 검색: 품명·규격 키워드 (공백 무시 부분일치) */
  function search(db, keyword, filter) {
    if (!db || !db.records || !keyword) return [];
    const key = keyword.replace(/\s/g, '');
    if (!key) return [];
    const f = filter || {};
    return db.records.filter(r => {
      if (f.part && r.part !== f.part) return false;
      const hay = (r.code + r.title).replace(/\s/g, '');
      return hay.includes(key);
    }).slice(0, 30);
  }

  const Ilwi = { compute, search, isPerQuantityBasis, parseBasis };
  root.Ilwi = Ilwi;
  if (typeof module !== 'undefined' && module.exports) module.exports = Ilwi;
})(typeof globalThis !== 'undefined' ? globalThis : this);
