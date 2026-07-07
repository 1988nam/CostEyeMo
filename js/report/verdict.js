/**
 * CostEyeMo — 판정 엔진 (결정적)
 *
 * 편차율·판정·금액영향은 전부 코드가 계산한다. LLM은 사유문만 쓴다.
 * 기준값(도면수량/기준단가)이 없는 축은 판정하지 않고 '근거부족'으로 표기.
 *
 * 판정 밴드 (config BANDS, % 기준):
 *   |편차| ≤ ok      → 적정
 *   ok < 편차 ≤ warn → 검토요망 (+), 과소 방향은 -warn 까지 검토요망
 *   편차 > warn      → 과다  /  편차 < -warn → 과소
 */
(function (root) {
  'use strict';

  const VERDICT = {
    OK: '적정',
    REVIEW: '검토요망',
    OVER: '과다',
    UNDER: '과소',
    NO_BASIS: '근거부족',
  };

  function bandVerdict(devPct, bands) {
    if (devPct == null) return VERDICT.NO_BASIS;
    const a = Math.abs(devPct);
    if (a <= bands.ok) return VERDICT.OK;
    if (a <= bands.warn) return VERDICT.REVIEW;
    return devPct > 0 ? VERDICT.OVER : VERDICT.UNDER;
  }

  const SEVERITY = [VERDICT.OK, VERDICT.REVIEW, VERDICT.UNDER, VERDICT.OVER, VERDICT.NO_BASIS];
  function worse(a, b) {
    return SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b;
  }

  /**
   * @param items      표준 항목 배열 (excel.js)
   * @param quantities {itemId: {value(내역단위 환산·할증 적용된 도면수량), detail}} — 없으면 수량축 근거부족
   * @param refPrices  {itemId: {price, source}} — 없으면 단가축 근거부족
   * @param bands      {ok, warn}
   */
  function computeVerdicts(items, quantities, refPrices, bands) {
    return items.map(item => {
      const q = quantities[item.id] || null;
      const ref = refPrices[item.id] || null;
      const submittedPrice = item.unitPrice.total;

      // 수량 축
      let qtyDevPct = null;
      if (q && q.value > 0) {
        qtyDevPct = (item.qtyAfter - q.value) / q.value * 100;
      }
      const qtyVerdict = bandVerdict(qtyDevPct, bands);

      // 단가 축
      let priceDevPct = null;
      if (ref && ref.price > 0 && submittedPrice != null) {
        priceDevPct = (submittedPrice - ref.price) / ref.price * 100;
      }
      const priceVerdict = bandVerdict(priceDevPct, bands);

      // 종합: 두 축 중 나쁜 쪽. 둘 다 근거부족이면 근거부족.
      let overall;
      if (qtyVerdict === VERDICT.NO_BASIS && priceVerdict === VERDICT.NO_BASIS) {
        overall = VERDICT.NO_BASIS;
      } else {
        const parts = [qtyVerdict, priceVerdict].filter(v => v !== VERDICT.NO_BASIS);
        overall = parts.reduce(worse, VERDICT.OK);
      }
      if (item.checkFailed) overall = worse(overall, VERDICT.REVIEW);

      // 금액 영향: 제출금액 − 기준금액 (양 축 기준값이 있는 것만)
      let amountImpact = null;
      if (q && q.value > 0 && ref && ref.price > 0 && submittedPrice != null) {
        amountImpact = item.qtyAfter * submittedPrice - q.value * ref.price;
      }

      // 설계변경 증감량 — 판정표에 상시 노출 (감액 항목 식별용). 증감 자체의 도면 대사는 전·후 도면 diff(Phase 3)
      const delta = item.qtyBefore != null ? item.qtyAfter - item.qtyBefore : null;

      return {
        itemId: item.id,
        qty: {
          submitted: item.qtyAfter, before: item.qtyBefore, delta,
          basis: q ? q.value : null, devPct: qtyDevPct, verdict: qtyVerdict, detail: q ? q.detail : null,
        },
        price: { submitted: submittedPrice, basis: ref ? ref.price : null, source: ref ? ref.source : null, devPct: priceDevPct, verdict: priceVerdict },
        checkFailed: item.checkFailed,
        partialPrice: !!item.partialPrice,
        overall,
        amountImpact,
      };
    });
  }

  function summarize(verdicts) {
    const byVerdict = {};
    // 과다(+)와 과소(−)를 넷팅한 합계는 상쇄 마스킹이 생긴다 → 방향별 분리 집계 병행
    let impact = 0, impactPlus = 0, impactMinus = 0, impactCount = 0;
    for (const v of verdicts) {
      byVerdict[v.overall] = (byVerdict[v.overall] || 0) + 1;
      if (v.amountImpact != null) {
        impact += v.amountImpact;
        if (v.amountImpact > 0) impactPlus += v.amountImpact;
        else impactMinus += v.amountImpact;
        impactCount++;
      }
    }
    return {
      total: verdicts.length, byVerdict,
      amountImpact: impactCount ? impact : null,
      impactPlus: impactCount ? impactPlus : null,
      impactMinus: impactCount ? impactMinus : null,
      impactCount,
    };
  }

  /**
   * 판정표 CSV (BOM 포함 — 엑셀 한글 호환).
   * @param meta 감사 추적 메타 {bands, laborPeriod, pumsemSource, drawingUnit, files} — 하단에 기준정보 블록으로 기록
   */
  function toCsv(items, verdicts, meta) {
    const vmap = {};
    for (const v of verdicts) vmap[v.itemId] = v;
    const esc = s => {
      const t = s == null ? '' : String(s);
      return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const fmt = (n, d) => (n == null ? '' : Number(n.toFixed(d == null ? 2 : d)));
    const rows = [[
      '행', '공종', '품명', '규격', '단위',
      '당초수량', '변경수량', '증감', '도면수량(할증적용)', '수량편차%', '수량판정',
      '제출단가', '기준단가', '기준출처', '단가편차%', '단가판정',
      '검산오류', '종합판정', '금액영향(원)',
    ]];
    for (const item of items) {
      const v = vmap[item.id];
      if (!v) continue;
      rows.push([
        item.row, item.trade, item.name, item.spec, item.unit,
        fmt(v.qty.before, 3), fmt(v.qty.submitted, 3), fmt(v.qty.delta, 3),
        fmt(v.qty.basis, 3), fmt(v.qty.devPct, 1), v.qty.verdict,
        fmt(v.price.submitted, 0), fmt(v.price.basis, 0), v.price.source || '', fmt(v.price.devPct, 1), v.price.verdict,
        v.checkFailed ? 'Y' : '', v.overall, fmt(v.amountImpact, 0),
      ]);
    }
    // 감사 추적: 이 판정이 어떤 기준·입력으로 나왔는지 재현 가능하게 기록 (DESIGN §8-5)
    rows.push([]);
    rows.push(['[기준정보]']);
    rows.push(['생성일시', new Date().toISOString()]);
    if (meta) {
      if (meta.bands) rows.push(['판정밴드', `적정 ±${meta.bands.ok}% / 검토요망 ±${meta.bands.warn}%`]);
      if (meta.laborPeriod) rows.push(['노임단가', meta.laborPeriod]);
      if (meta.pumsemSource) rows.push(['표준품셈 DB', meta.pumsemSource]);
      if (meta.drawingUnit) rows.push(['도면단위', meta.drawingUnit]);
      for (const [kind, f] of Object.entries(meta.files || {})) {
        rows.push([`입력파일(${kind})`, f.name || '', f.sha256 || '']);
      }
    }
    return '﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n');
  }

  const Verdict = { VERDICT, bandVerdict, computeVerdicts, summarize, toCsv, worse };
  root.Verdict = Verdict;
  if (typeof module !== 'undefined' && module.exports) module.exports = Verdict;
})(typeof globalThis !== 'undefined' ? globalThis : this);
