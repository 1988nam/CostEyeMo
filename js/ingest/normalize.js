/**
 * CostEyeMo — 품명/규격/단위 정규화
 * 표기 편차("㎡"/"M2", "동관(THP) 15mm"/"THP동관 15A")를 흡수해 매칭 성공률을 올린다.
 * 확정된 매칭은 향후 KV 학습 사전으로 축적 (Phase 2).
 */
(function (root) {
  'use strict';

  const UNIT_MAP = {
    '㎡': 'm2', 'm2': 'm2', 'M2': 'm2', '평방미터': 'm2', 'sqm': 'm2',
    '㎥': 'm3', 'm3': 'm3', 'M3': 'm3',
    'm': 'm', 'M': 'm', '미터': 'm', 'mm': 'mm', 'MM': 'mm',
    '개': 'ea', '개소': 'ea', '개공': 'ea', 'EA': 'ea', 'ea': 'ea', 'Ea': 'ea',
    '조': 'ea', '대': 'ea', '매': 'ea', '본': 'ea', '공': 'ea', 'SET': 'ea', 'set': 'ea',
    '식': 'ls', 'LS': 'ls', 'ls': 'ls',
    'ton': 'ton', 'TON': 'ton', 't': 'ton', '톤': 'ton',
    'kg': 'kg', 'KG': 'kg', 'ℓ': 'l', 'L': 'l', 'l': 'l', '리터': 'l',
    '인': 'in-day', '인일': 'in-day',
    'm당': 'm',
    // '회'/'열' 등은 도면 블록 개수와 무관한 단위 — ea로 오인 매핑하지 않는다 (근거부족 처리)
  };

  /** 단위 문자열 → 정규 단위 코드. 모르면 소문자 trim 그대로. */
  function normUnit(u) {
    if (u == null) return '';
    const t = String(u).trim();
    return UNIT_MAP[t] || UNIT_MAP[t.toLowerCase()] || t.toLowerCase();
  }

  /** 측정 유형 추론: 단위 기반 (m→길이, m2→면적, ea→개수). 모호하면 null */
  function measureTypeFromUnit(unitCode) {
    if (unitCode === 'm' || unitCode === 'mm') return 'length';
    if (unitCode === 'm2') return 'area';
    if (unitCode === 'ea') return 'count';
    return null; // m3, ton, ls 등은 도면 직접 산출 불가 → 근거부족 후보
  }

  /**
   * 품명·규격 매칭 키: NFKC + 공백/괄호류 제거 + 대문자.
   * 소수점(.)은 보존한다 — 제거하면 "1.5T"와 "15T"가 충돌해 타규격 단가가 매칭된다.
   */
  function normKey(s) {
    if (s == null) return '';
    return String(s)
      .normalize('NFKC')
      .replace(/[\s()\[\]{}·,_\-/]/g, '')
      .toUpperCase();
  }

  /**
   * 숫자 파싱 (전체 문자열 매칭 — "1-2", "15A" 같은 부분 파싱 금지):
   *  "1,234.5" / "₩3,000" / "(1,234)"·"△1,000"(회계식 음수 — 감액 표기) 지원.
   */
  function parseNum(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    let s = String(v).replace(/[,₩\s]/g, '').replace(/원$/, '');
    if (!s || s === '-') return null;
    let sign = 1;
    if (/^\(.+\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }        // (1234) 회계식
    else if (/^[△▲-]/.test(s)) { sign = -1; s = s.slice(1); }        // △1234 감액식
    if (!/^\d+(\.\d+)?$/.test(s)) return null;                        // 전체 매칭만 허용
    const n = parseFloat(s);
    return Number.isFinite(n) ? sign * n : null;
  }

  const Normalize = { normUnit, measureTypeFromUnit, normKey, parseNum, UNIT_MAP };
  root.Normalize = Normalize;
  if (typeof module !== 'undefined' && module.exports) module.exports = Normalize;
})(typeof globalThis !== 'undefined' ? globalThis : this);
