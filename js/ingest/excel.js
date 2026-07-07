/**
 * CostEyeMo — 설계변경 내역서(xlsx) 인제스트
 *
 * 값은 전부 코드가 읽는다. 헤더 자동 탐지는 best-effort이고,
 * 최종 컬럼 매핑은 UI에서 사용자가 확인·수정한다 (사람 확인 게이트).
 * 필요 시 Gemini가 컬럼 매핑 "제안"만 한다.
 */
(function (root) {
  'use strict';

  const N = (typeof module !== 'undefined' && module.exports)
    ? require('./normalize.js')
    : root.Normalize;

  // 매핑 대상 필드 정의 (id, 라벨, 헤더 키워드 후보)
  const FIELDS = [
    { id: 'trade', label: '공종', keywords: ['공종', '공사구분', '구분'], required: false },
    { id: 'name', label: '품명', keywords: ['품명', '품 명', '명칭', '품목', '공종및품명', '내역'], required: true },
    { id: 'spec', label: '규격', keywords: ['규격', '규 격', '사양'], required: false },
    { id: 'unit', label: '단위', keywords: ['단위', '단 위'], required: true },
    { id: 'qtyBefore', label: '수량(변경전)', keywords: ['당초수량', '변경전수량', '기존수량', '당초'], required: false },
    { id: 'qtyAfter', label: '수량(변경후)', keywords: ['변경수량', '변경후수량', '금회수량', '수량'], required: true },
    { id: 'unitPriceMaterial', label: '단가-재료비', keywords: ['재료비단가', '재료비'], required: false },
    { id: 'unitPriceLabor', label: '단가-노무비', keywords: ['노무비단가', '노무비'], required: false },
    { id: 'unitPriceExpense', label: '단가-경비', keywords: ['경비단가', '경비'], required: false },
    { id: 'unitPriceTotal', label: '단가-합계', keywords: ['합계단가', '단가합계', '단가'], required: false },
    { id: 'amount', label: '금액', keywords: ['합계금액', '금액'], required: false },
    { id: 'note', label: '비고/산출근거', keywords: ['비고', '산출근거', '근거'], required: false },
  ];

  function cellStr(v) {
    return v == null ? '' : String(v).trim();
  }

  /** 워크북 → {sheetNames, readSheet(name)} */
  function loadWorkbook(arrayBuffer) {
    const XLSX = root.XLSX || (typeof require !== 'undefined' ? require('../../vendor/xlsx.full.min.js') : null);
    if (!XLSX) throw new Error('SheetJS(XLSX)가 로드되지 않았습니다.');
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    return {
      sheetNames: wb.SheetNames.slice(),
      readSheet(name) {
        const ws = wb.Sheets[name];
        // header:1 → 2차원 배열, 병합 셀은 좌상단만 값 존재
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true });
        const merges = (ws['!merges'] || []).map(m => ({ r1: m.s.r, c1: m.s.c, r2: m.e.r, c2: m.e.c }));
        return { rows, merges };
      },
    };
  }

  /** 병합 정보로 헤더 행의 빈 셀을 채운다 (그룹 헤더 "단가[재료비|노무비|경비]" 대응) */
  function fillMerged(rows, merges) {
    const out = rows.map(r => r.slice());
    for (const m of merges) {
      const v = (rows[m.r1] || [])[m.c1];
      if (v == null) continue;
      for (let r = m.r1; r <= m.r2 && r < out.length; r++) {
        for (let c = m.c1; c <= m.c2; c++) {
          if (out[r][c] == null) out[r][c] = v;
        }
      }
    }
    return out;
  }

  const HEADER_HINTS = ['품명', '품 명', '명칭', '규격', '단위', '수량', '단가', '금액', '공종', '비고'];

  /** 헤더 행 탐지: 상위 20행에서 힌트 매칭 수가 가장 많은 행 (2행 헤더 지원) */
  function detectHeader(rows) {
    let best = { row: -1, score: 0 };
    const scan = Math.min(rows.length, 20);
    for (let r = 0; r < scan; r++) {
      let score = 0;
      for (const cell of rows[r] || []) {
        const s = cellStr(cell).replace(/\s/g, '');
        if (s && HEADER_HINTS.some(h => s.includes(h.replace(/\s/g, '')))) score++;
      }
      if (score > best.score) best = { row: r, score };
    }
    if (best.score < 2) return null;

    // 다음 행이 하위 헤더(재료비/노무비/경비/합계/당초/변경)면 2행 헤더.
    // 단, 첫 데이터 행 오탐 방지: 숫자 셀이 많은 행(수량·단가가 든 데이터 행)은 헤더가 아니다.
    const sub = rows[best.row + 1] || [];
    const subHints = ['재료비', '노무비', '경비', '합계', '당초', '변경', '금회'];
    const hasHint = sub.some(c => {
      const s = cellStr(c).replace(/\s/g, '');
      return s && subHints.some(h => s.includes(h));
    });
    const nonEmpty = sub.filter(c => c != null && cellStr(c) !== '');
    const numericRatio = nonEmpty.length
      ? nonEmpty.filter(c => typeof c === 'number' || /^[\d,.\s]+$/.test(cellStr(c))).length / nonEmpty.length
      : 0;
    const isTwoRow = hasHint && numericRatio <= 0.3;
    return { row: best.row, depth: isTwoRow ? 2 : 1 };
  }

  /** 열별 유효 헤더 문자열 생성 ("단가 재료비" 처럼 상·하위 결합) */
  function effectiveHeaders(rows, header) {
    const top = rows[header.row] || [];
    const sub = header.depth === 2 ? (rows[header.row + 1] || []) : [];
    const width = Math.max(top.length, sub.length);
    const headers = [];
    for (let c = 0; c < width; c++) {
      const a = cellStr(top[c]);
      const b = cellStr(sub[c]);
      headers.push((a && b && a !== b) ? `${a} ${b}` : (a || b));
    }
    return headers;
  }

  /** 키워드 기반 자동 컬럼 매핑 (UI에서 사용자 수정 가능) */
  function autoMapColumns(headers) {
    const mapping = {}; // fieldId → colIndex
    const used = new Set();
    // 구체적 키워드(긴 것) 우선 매칭되도록 필드 순회는 keywords 길이 내림차순
    for (const field of FIELDS) {
      let bestCol = -1, bestLen = 0;
      headers.forEach((h, c) => {
        if (used.has(c)) return;
        const s = h.replace(/\s/g, '');
        if (!s) return;
        for (const kw of field.keywords) {
          const k = kw.replace(/\s/g, '');
          if (s.includes(k) && k.length > bestLen) { bestCol = c; bestLen = k.length; }
        }
      });
      if (bestCol >= 0) { mapping[field.id] = bestCol; used.add(bestCol); }
    }
    return mapping;
  }

  /**
   * 데이터 행 → 표준 항목 스키마.
   * 금액 검산(수량×단가≈금액)이 어긋나면 checkFailed 플래그 (OCR/입력 오류 방어).
   */
  function extractItems(rows, header, mapping) {
    const startRow = header.row + header.depth;
    const items = [];
    const col = id => (mapping[id] != null ? mapping[id] : -1);
    const get = (r, id) => (col(id) >= 0 ? rows[r][col(id)] : null);

    // 빈 행 연속에 의한 조기 종료 없음 — 공종 구분용 여백 뒤 항목이 무언 탈락하던 결함 수정
    for (let r = startRow; r < rows.length; r++) {
      const row = rows[r] || [];
      const name = cellStr(get(r, 'name'));
      const isEmpty = row.every(c => c == null || cellStr(c) === '');
      if (isEmpty) continue;

      // 소계/합계 행 스킵
      if (/^(소\s*계|합\s*계|총\s*계|계)$/.test(name.replace(/\s/g, ''))) continue;
      if (!name) continue;

      const qtyAfter = N.parseNum(get(r, 'qtyAfter'));
      if (qtyAfter == null) continue; // 수량 없는 행은 제목/구분 행으로 간주

      const mat = N.parseNum(get(r, 'unitPriceMaterial'));
      const lab = N.parseNum(get(r, 'unitPriceLabor'));
      const exp = N.parseNum(get(r, 'unitPriceExpense'));
      let total = N.parseNum(get(r, 'unitPriceTotal'));
      let partialPrice = false;
      if (total == null && (mat != null || lab != null || exp != null)) {
        total = (mat || 0) + (lab || 0) + (exp || 0);
        // 일부 축이 비어 있는 조합 합계 — 병합셀/누락일 수 있어 표식을 남긴다
        partialPrice = (mat == null || lab == null || exp == null);
      }
      const amount = N.parseNum(get(r, 'amount'));

      const item = {
        id: `item-${items.length + 1}`,
        row: r + 1, // 1-기준 엑셀 행 번호 (근거 추적용)
        trade: cellStr(get(r, 'trade')),
        name,
        spec: cellStr(get(r, 'spec')),
        unit: cellStr(get(r, 'unit')),
        unitCode: N.normUnit(get(r, 'unit')),
        qtyBefore: N.parseNum(get(r, 'qtyBefore')),
        qtyAfter,
        unitPrice: { material: mat, labor: lab, expense: exp, total },
        partialPrice,
        amount,
        checkFailed: false,
      };

      // 검산: 수량 × 단가합계 ≈ 금액 (0.5% + 반올림 여유)
      if (amount != null && total != null) {
        const calc = qtyAfter * total;
        if (Math.abs(calc - amount) > Math.max(Math.abs(calc) * 0.005, 10)) {
          item.checkFailed = true;
        }
      }
      items.push(item);
    }
    return items;
  }

  const ExcelIngest = { FIELDS, loadWorkbook, fillMerged, detectHeader, effectiveHeaders, autoMapColumns, extractItems };
  root.ExcelIngest = ExcelIngest;
  if (typeof module !== 'undefined' && module.exports) module.exports = ExcelIngest;
})(typeof globalThis !== 'undefined' ? globalThis : this);
