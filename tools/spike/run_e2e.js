/**
 * 헤드리스 엔드투엔드 테스트 — 브라우저 없이 전체 파이프라인을 검증한다.
 * (내역서 xlsx → 항목 추출 → DXF 측정 → 기준단가 매칭 → 판정)
 *
 * 실행: node tools/spike/gen_dxf.js && node tools/sample/gen_sample.js && node tools/spike/run_e2e.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

// 브라우저 전역을 흉내: mapping.js 등 window 네임스페이스 모듈 로드 준비
globalThis.XLSX = require('../../vendor/xlsx.full.min.js');
globalThis.Normalize = require('../../js/ingest/normalize.js');
globalThis.Geometry = require('../../js/takeoff/geometry.js');
globalThis.Inventory = require('../../js/takeoff/inventory.js');
const DxfParse = require('../../js/takeoff/dxf_parse.js');
const ExcelIngest = require('../../js/ingest/excel.js');
const RefPrice = require('../../js/pricing/ref_price.js');
const Verdict = require('../../js/report/verdict.js');
require('../../js/takeoff/mapping.js'); // globalThis.Mapping 등록
const Mapping = globalThis.Mapping;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
function checkNear(name, actual, expected, relTol) {
  const ok = actual != null && Math.abs(actual - expected) <= Math.abs(expected) * (relTol || 1e-9);
  check(name, ok, `실제 ${actual} ≠ 기대 ${expected}`);
}

const sampleDir = path.join(__dirname, '..', '..', 'sample');

// ── 1) 내역서 인제스트 ─────────────────────────────────────────────
console.log('\n[E2E-1] 내역서 인제스트');
const xlsxBuf = fs.readFileSync(path.join(sampleDir, 'sample_naeyeok.xlsx'));
const wb = ExcelIngest.loadWorkbook(new Uint8Array(xlsxBuf).buffer);
const { rows, merges } = wb.readSheet(wb.sheetNames[0]);
const sheet = ExcelIngest.fillMerged(rows, merges);
const header = ExcelIngest.detectHeader(sheet);
check('헤더 탐지 (1행)', header && header.row === 0 && header.depth === 1);
const headers = ExcelIngest.effectiveHeaders(sheet, header);
const colMap = ExcelIngest.autoMapColumns(headers);
check('필수 컬럼 자동 매핑 (품명/단위/수량)', colMap.name != null && colMap.unit != null && colMap.qtyAfter != null);
check('당초/변경 수량 구분', colMap.qtyBefore !== colMap.qtyAfter);
const items = ExcelIngest.extractItems(sheet, header, colMap);
check('항목 6개 추출', items.length === 6, `실제 ${items.length}개`);
check('단가 합계 조합 (재+노+경)', items[0].unitPrice.total === 11300);
check('검산 오류 감지 (잡철물 1×500,000≠450,000)', items[5].checkFailed === true);
check('정상 행 검산 통과', items.slice(0, 5).every(i => !i.checkFailed));
check('단위 정규화 (㎡→m2, 개→ea, 식→ls)',
  items[3].unitCode === 'm2' && items[1].unitCode === 'ea' && items[5].unitCode === 'ls');

// ── 2) 도면 측정 (매핑 확정 시뮬레이션) ────────────────────────────
console.log('\n[E2E-2] 도면 측정');
const doc = DxfParse.parse(fs.readFileSync(path.join(sampleDir, 'site_change.dxf'), 'utf8'));
const inv = globalThis.Inventory.buildInventory(doc);
check('인벤토리 생성', inv.layers.length >= 6 && inv.blocks.length === 2);

// 휴리스틱 제안이 최소한 형태(측정유형)는 잡는지
const suggested = Mapping.heuristicSuggest(items, inv);
check('휴리스틱: 단위 기반 측정유형 추론',
  suggested[0].measure === 'length' && suggested[3].measure === 'area' &&
  suggested[1].measure === 'count' && suggested[5].measure === 'none');

// 사용자 확정 시뮬레이션 (매핑 승인 UI에서 사람이 하는 일)
const confirm = (idx, patch) => Object.assign(suggested[idx], patch, { confirmed: true, suggestedBy: 'user' });
confirm(0, { measure: 'length', layer: 'M-PIPE-CW', lossPct: 5 });
confirm(1, { measure: 'count', block: 'GATE_VALVE', layer: 'P-VALVE' }); // 레이어 한정 — 배열삽입 테스트 블록 제외
confirm(2, { measure: 'count', block: 'ELBOW' });
confirm(3, { measure: 'area', layer: 'A-FLOOR-EPXY' });
confirm(4, { measure: 'area', layer: 'H-EPOXY' });
// suggested[5] (잡철물/식)는 미확정 → 근거부족이어야 함

const quantities = Mapping.measure(doc, items, suggested, 'mm');
const PI = Math.PI;
checkNear('동관 길이: (8000+1000π)mm → m × 할증5%',
  quantities[items[0].id].value, (8000 + 1000 * PI) / 1000 * 1.05);
checkNear('게이트밸브 개수 5', quantities[items[1].id].value, 5);
checkNear('엘보 개수 2', quantities[items[2].id].value, 2);
checkNear('에폭시 면적: mm²→m²', quantities[items[3].id].value, (24e6 + 1.25e6 * PI) * 1e-6);
checkNear('하드너 해치 면적 6m²', quantities[items[4].id].value, 6);
check('미확정 항목은 측정치 없음 (근거부족 예정)', quantities[items[5].id] === undefined);

// ── 3) 기준단가 매칭 ───────────────────────────────────────────────
console.log('\n[E2E-3] 기준단가 CSV 매칭');
const refRecords = RefPrice.loadCsv(fs.readFileSync(path.join(sampleDir, 'ref_prices.csv'), 'utf8'));
check('CSV 5건 로드', refRecords.length === 5);
const refPrices = {};
for (const item of items) {
  const rec = RefPrice.match(item, refRecords);
  if (rec) refPrices[item.id] = { price: rec.price, source: rec.source };
}
check('5건 자동 매칭 (잡철물은 미매칭)', Object.keys(refPrices).length === 5 && !refPrices[items[5].id]);
check('규격 포함 완전키 매칭 (게이트밸브 15A=32,000)', refPrices[items[1].id].price === 32000);

// 적대적 리뷰 패치 회귀: 품명 단독 폴백 제거 — 타규격에 단가가 붙으면 안 된다
const N2 = globalThis.Normalize;
check('타규격(동관 25A) → 매칭 안 됨 (구버그: 15A 단가 적용)',
  RefPrice.match({ name: '동관(THP)', spec: '25A', unitCode: 'm' }, refRecords) === null);
check('normKey 소수점 보존 (1.5T ≠ 15T)', N2.normKey('합판 1.5T') !== N2.normKey('합판 15T'));
check('회계식 감액 표기 파싱 ((5.0)→-5, △1,000→-1000)',
  N2.parseNum('(5.0)') === -5 && N2.parseNum('△1,000') === -1000);
check('부분 문자열 오파싱 금지 (1-2→null, 5%→null)',
  N2.parseNum('1-2') === null && N2.parseNum('5%') === null);

// ── 4) 판정 ────────────────────────────────────────────────────────
console.log('\n[E2E-4] 판정');
const verdicts = Verdict.computeVerdicts(items, quantities, refPrices, { ok: 5, warn: 15 });
const expect = [
  { name: '동관(THP)', overall: '적정' },       // 수량 +2.6%, 단가 +2.7%
  { name: '게이트밸브', overall: '과다' },       // 단가 +40.6%
  { name: '엘보', overall: '과다' },             // 수량 +50%
  { name: '에폭시 도장', overall: '과다' },      // 수량 +25.3%
  { name: '바닥 하드너', overall: '적정' },      // 수량 +3.3%, 단가 -2.4%
  { name: '잡철물 제작설치', overall: '근거부족' },
];
expect.forEach((e, i) => {
  check(`판정 ${e.name} → ${e.overall}`, verdicts[i].overall === e.overall,
    `실제 ${verdicts[i].overall} (수량 ${verdicts[i].qty.verdict}/${verdicts[i].qty.devPct && verdicts[i].qty.devPct.toFixed(1)}%, ` +
    `단가 ${verdicts[i].price.verdict}/${verdicts[i].price.devPct && verdicts[i].price.devPct.toFixed(1)}%)`);
});
checkNear('게이트밸브 단가편차 +40.6%', verdicts[1].price.devPct, (45000 - 32000) / 32000 * 100, 1e-6);
checkNear('금액영향(게이트밸브) = +65,000원', verdicts[1].amountImpact, 5 * 45000 - 5 * 32000, 1e-9);

const sum = Verdict.summarize(verdicts);
check('요약: 적정2 과다3 근거부족1',
  sum.byVerdict['적정'] === 2 && sum.byVerdict['과다'] === 3 && sum.byVerdict['근거부족'] === 1,
  JSON.stringify(sum.byVerdict));

const csv = Verdict.toCsv(items, verdicts, { bands: { ok: 5, warn: 15 }, laborPeriod: '테스트', drawingUnit: 'mm' });
const csvLines = csv.split('\r\n');
check('CSV 생성 (BOM + 판정 7행 + 기준정보 블록)',
  csv.charCodeAt(0) === 0xFEFF && csvLines.length >= 10 && csv.includes('[기준정보]') && csv.includes('당초수량'));
check('CSV에 증감 열 포함', csvLines[0].includes('증감'));

console.log(`\n결과: PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);
