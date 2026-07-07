/**
 * Phase 2 테스트 — 품셈 ETL 산출물 + 일위대가 재구성 엔진 검증
 *
 * 실행: node tools/pumsem-etl/etl.js && node tools/spike/run_phase2.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const Ilwi = require('../../js/pricing/ilwi.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
function checkNear(name, actual, expected) {
  const ok = actual != null && Math.abs(actual - expected) <= Math.abs(expected) * 1e-9;
  check(name, ok, `실제 ${actual} ≠ 기대 ${expected}`);
}

// ── 1) ETL 산출물 정합성 ───────────────────────────────────────────
console.log('\n[P2-1] 품셈 ETL 산출물');
const dbPath = path.join(__dirname, '..', '..', 'data', 'pumsem', 'pumsem_draft.json');
if (!fs.existsSync(dbPath)) {
  console.error('먼저 실행: node tools/pumsem-etl/etl.js');
  process.exit(2);
}
const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
check('인력품 레코드 150개 이상', db.records.length >= 150, `실제 ${db.records.length}`);
check('메타에 "검수 전" 경고 존재', db.meta.note.includes('검수'));

// 원문 대조 표본: 2-7-1 강관비계 (개정판 ㎡당: 비계공 0.05/0.06/0.07, 보통인부 0.02×3)
const r271 = db.records.find(r => r.code === '2-7-1' && r.basis === '㎡당');
check('2-7-1 강관비계(㎡당) 존재', !!r271);
if (r271) {
  check('2-7-1 부문·장 귀속', r271.part === '공통부문' && r271.chapter.includes('가설공사'),
    `${r271.part}/${r271.chapter}`);
  const bg = r271.labor.find(l => l.trade === '비계공');
  const bt = r271.labor.find(l => l.trade === '보통인부');
  check('비계공 0.05/0.06/0.07', bg && JSON.stringify(bg.values) === '[0.05,0.06,0.07]',
    bg && JSON.stringify(bg.values));
  check('보통인부 0.02×3', bt && JSON.stringify(bt.values) === '[0.02,0.02,0.02]',
    bt && JSON.stringify(bt.values));
  check('경비율 2% (공구손료) 추출', r271.expenseRule && r271.expenseRule.pct === 2);
}

// 검수 플래그 무결성: needsReview=false 레코드의 모든 인력행에 values 존재
const clean = db.records.filter(r => !r.needsReview);
check('자동해석 레코드는 전 행 values 보유',
  clean.every(r => r.labor.every(l => Array.isArray(l.values) && l.values.length > 0)));

// 부문 분포 (우선 공종 커버 확인)
const parts = {};
for (const r of db.records) parts[r.part] = (parts[r.part] || 0) + 1;
check('공통·토목·건축 부문 추출됨', parts['공통부문'] > 0 && parts['토목부문'] > 0 && parts['건축부문'] > 0,
  JSON.stringify(parts));

// ── 2) 일위대가 엔진 ───────────────────────────────────────────────
console.log('\n[P2-2] 일위대가 재구성 엔진');
const RATES = { meta: { period: '테스트' }, rates: { '비계공': 200000, '보통인부': 150000 } };

if (r271) {
  // 10m이하(열0): 0.05×200,000 + 0.02×150,000 = 13,000 / 경비 2% = 260 / 계 13,260
  const c0 = Ilwi.compute(r271, RATES, { columnIndex: 0 });
  check('계산 성공 (ok)', c0.ok, JSON.stringify(c0.reasons));
  checkNear('노무비 13,000', c0.laborCost, 13000);
  checkNear('경비(2%) 260', c0.expense, 260);
  checkNear('합계 13,260', c0.total, 13260);

  // 30m이하(열2): 0.07×200,000 + 0.02×150,000 = 17,000 + 340 = 17,340
  const c2 = Ilwi.compute(r271, RATES, { columnIndex: 2 });
  checkNear('열 선택(20~30m) 17,340', c2.total, 17340);

  // 재료비 합산
  const cm = Ilwi.compute(r271, RATES, { columnIndex: 0, materialPrice: 5000 });
  checkNear('재료비 합산 18,260', cm.total, 18260);

  // 노임 누락 → 단가 생성 금지 (근거부족)
  const cMissing = Ilwi.compute(r271, { rates: { '비계공': 200000 } }, {});
  check('노임 누락 시 ok=false + missingRates', !cMissing.ok && cMissing.missingRates.includes('보통인부'));
  check('노임 누락 시 total=null (추정 금지)', cMissing.total === null);
}

// 일당(작업조) 표는 단가화 거부
const rDaily = db.records.find(r => r.basis === '일당');
if (rDaily) {
  const cd = Ilwi.compute(rDaily, RATES, {});
  check('일당 기준 표 → 단가화 거부', !cd.ok && cd.reasons.length > 0);
}

// 검색
const hits = Ilwi.search(db, '강관비계');
check('검색: "강관비계" 결과 존재', hits.length > 0 && hits.every(h => (h.code + h.title).includes('강관비계') || h.title.replace(/\s/g, '').includes('강관비계')));
check('검색: 부문 필터', Ilwi.search(db, '비계', { part: '공통부문' }).every(h => h.part === '공통부문'));

// ── 3) 실제 노임단가(2026 상반기) 통합 ─────────────────────────────
console.log('\n[P2-3] 노임단가 통합');
const LR = require('../../data/labor_rates.js');
check('labor_rates.js 로드 (Node/브라우저 겸용)', LR && typeof LR.rates === 'object');
check('2026 상반기 20개 직종 이상 등록', Object.keys(LR.rates).length >= 20,
  `실제 ${Object.keys(LR.rates).length}개`);
check('적용기간·출처 메타 기록', LR.meta.period.includes('2026') && LR.meta.source.length > 0);

if (r271) {
  // 강관비계 10m이하: 비계공 0.05인 + 보통인부 0.02인 (독립 재계산과 대조)
  const real = Ilwi.compute(r271, LR, { columnIndex: 0 });
  const expLabor = 0.05 * LR.rates['비계공'] + 0.02 * LR.rates['보통인부'];
  check('실노임 일위대가 계산 성공', real.ok, JSON.stringify(real.reasons));
  checkNear('노무비 = Σ(품×노임)', real.laborCost, expLabor);
  checkNear('합계 = 노무비 × 1.02 (경비 2%)', real.total, expLabor * 1.02);
  console.log(`  → 강관비계 설치·해체(10m이하) 기준 일위대가: ${Math.round(real.total).toLocaleString('ko-KR')}원/㎡ (노무비+경비)`);
}

console.log(`\n결과: PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);
