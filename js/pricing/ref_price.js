/**
 * CostEyeMo — 기준단가 관리 (Phase 1: 수동 입력 + CSV 업로드)
 *
 * Phase 1.5에서 costeyemo-worker 경유 조달청 가격정보 API(data.go.kr)가 붙는다.
 * 기준값이 없는 항목은 억지로 판정하지 않고 '근거부족'으로 남긴다 (DESIGN.md §8-2).
 *
 * CSV 형식(UTF-8, 첫 행 헤더): 품명,규격,단위,기준단가,출처
 */
(function (root) {
  'use strict';

  const N = (typeof module !== 'undefined' && module.exports)
    ? require('../ingest/normalize.js')
    : root.Normalize;

  function parseCsv(text) {
    // 간이 CSV (따옴표 필드 지원)
    const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/).filter(l => l.trim());
    const out = [];
    for (const line of lines) {
      const cells = [];
      let cur = '', inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQ) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') inQ = false;
          else cur += ch;
        } else if (ch === '"') inQ = true;
        else if (ch === ',') { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      out.push(cells.map(c => c.trim()));
    }
    return out;
  }

  /** CSV → 기준단가 레코드 배열 [{name, spec, unit, price, source, key}] */
  function loadCsv(text) {
    const rows = parseCsv(text);
    if (rows.length < 2) return [];
    const header = rows[0].map(h => h.replace(/\s/g, ''));
    const idx = kw => header.findIndex(h => h.includes(kw));
    const iName = idx('품명'), iSpec = idx('규격'), iUnit = idx('단위'),
      iPrice = idx('단가'), iSource = idx('출처');
    if (iName < 0 || iPrice < 0) throw new Error('CSV에 품명/기준단가 컬럼이 필요합니다.');
    const records = [];
    for (const r of rows.slice(1)) {
      const price = N.parseNum(r[iPrice]);
      if (!r[iName] || price == null) continue;
      records.push({
        name: r[iName],
        spec: iSpec >= 0 ? (r[iSpec] || '') : '',
        unit: iUnit >= 0 ? (r[iUnit] || '') : '',
        price,
        source: iSource >= 0 ? (r[iSource] || 'CSV') : 'CSV',
        key: N.normKey(r[iName]) + '|' + N.normKey(iSpec >= 0 ? r[iSpec] : ''),
        keyNameOnly: N.normKey(r[iName]),
      });
    }
    return records;
  }

  /**
   * 항목에 기준단가 매칭: 품명+규격 완전일치만.
   * 품명 단독 폴백은 하지 않는다 — 타규격 단가가 조용히 붙는 오판 경로였음(적대적 리뷰 #3).
   * 단위가 기재돼 있고 서로 다르면 매칭하지 않는다 (m당 단가 ↔ 개당 단가 비교 방지).
   */
  function match(item, records) {
    const fullKey = N.normKey(item.name) + '|' + N.normKey(item.spec);
    const exact = records.filter(rec => rec.key === fullKey);
    if (exact.length !== 1) return null; // 0건 또는 중복 — 사람 확인 (근거부족)
    const rec = exact[0];
    if (rec.unit && item.unitCode && N.normUnit(rec.unit) !== item.unitCode) return null;
    return rec;
  }

  const RefPrice = { parseCsv, loadCsv, match };
  root.RefPrice = RefPrice;
  if (typeof module !== 'undefined' && module.exports) module.exports = RefPrice;
})(typeof globalThis !== 'undefined' ? globalThis : this);
