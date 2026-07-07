/**
 * 실도면 상세 리포트 — 수량산출 관점에서 도면 구성을 분석한다.
 * 실행: node tools/spike/report_dxf.js "도면.dxf" [레이어필터정규식]
 */
'use strict';
const fs = require('fs');
const DxfParse = require('../../js/takeoff/dxf_parse.js');
const Inventory = require('../../js/takeoff/inventory.js');

const file = process.argv[2];
const filterRe = process.argv[3] ? new RegExp(process.argv[3]) : null;
if (!file) { console.error('사용법: node tools/spike/report_dxf.js <도면.dxf> [레이어정규식]'); process.exit(2); }

const raw = fs.readFileSync(file);
let text = raw.toString('utf8');
if (text.includes('�')) text = new TextDecoder('euc-kr').decode(raw);

const doc = DxfParse.parse(text);
const inv = Inventory.buildInventory(doc);
const unit = DxfParse.INSUNITS[doc.header.insunits];
const f1 = unit ? Inventory.unitFactor(unit, 1) : null;
const f2 = unit ? Inventory.unitFactor(unit, 2) : null;

console.log(`도면: ${file}`);
console.log(`버전 ${doc.header.acadver} · $INSUNITS=${doc.header.insunits}(${unit || '미상'}) · ` +
  `레이어 ${doc.layers.length} · 엔티티 ${doc.entities.length} · 스킵 ${JSON.stringify(doc.stats.skipped)}`);
if (doc.warnings.length) console.log('경고:', doc.warnings.slice(0, 10).join(' / '));

// 수량 관련 레이어 (필터 지정 시 해당 레이어만, 아니면 길이/면적/블록 있는 전체)
console.log('\n── 레이어별 측정 가능 수량 ──');
const rows = [];
for (const L of inv.layers) {
  if (filterRe && !filterRe.test(L.name)) continue;
  if (!filterRe && L.totalLength === 0 && L.totalArea === 0) continue;
  rows.push({
    layer: L.name,
    counts: Object.entries(L.counts).map(([t, c]) => `${t}×${c}`).join(','),
    lengthM: f1 ? (L.totalLength * f1) : L.totalLength,
    areaM2: f2 ? (L.totalArea * f2) : L.totalArea,
    approx: L.approxCount,
  });
}
rows.sort((a, b) => b.areaM2 - a.areaM2);
for (const r of rows) {
  console.log(`[${r.layer}]`);
  console.log(`    ${r.counts}`);
  console.log(`    길이 ${r.lengthM.toLocaleString('ko-KR', { maximumFractionDigits: 1 })} ${unit ? 'm' : '(도면단위)'}` +
    ` · 폐합면적 ${r.areaM2.toLocaleString('ko-KR', { maximumFractionDigits: 2 })} ${unit ? 'm²' : ''}` +
    (r.approx ? ` · ⚠근사 ${r.approx}` : ''));
}

// 블록 (개수 산출 후보)
console.log('\n── 블록 INSERT (개수 산출 후보, 상위 20) ──');
for (const b of inv.blocks.slice(0, 20)) {
  console.log(`  ${b.name}: ${b.total}개 — ${Object.entries(b.byLayer).map(([l, c]) => `${l}×${c}`).join(', ')}`);
}

// 문자 표본 (수량표·산출근거가 도면에 적혀있는 경우 교차검증 소스)
console.log('\n── 문자 표본 (수량/면적 표기 감지) ──');
const qtyTexts = inv.texts.filter(t => /[\d,.]+\s*(㎡|m2|M2|㎥|EA|개|m|M)\b|면적|수량|산출/i.test(t.text));
for (const t of qtyTexts.slice(0, 25)) {
  console.log(`  [${t.layer}] ${t.text.replace(/\n/g, ' ').slice(0, 80)}`);
}
console.log(`  … 수량성 문자 총 ${qtyTexts.length}건 / 전체 문자 ${inv.texts.length}건`);

// 치수
if (inv.dimensions.length) {
  const ms = inv.dimensions.map(d => d.measurement).filter(v => v > 0);
  console.log(`\n── DIMENSION ${inv.dimensions.length}개 (실측값 표본: ${ms.slice(0, 10).map(v => Math.round(v)).join(', ')}) ──`);
}
