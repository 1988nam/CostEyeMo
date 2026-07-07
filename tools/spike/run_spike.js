/**
 * DXF 파싱 스파이크 — 기하 엔진 + 파서를 정답 대조로 검증한다.
 *
 * 실행: node tools/spike/gen_dxf.js && node tools/spike/run_spike.js [추가도면.dxf ...]
 *
 * 1부: 기하 엔진 단위 검증 (수기 계산 상수 대조 — 원/반원/사분호 등 정확해)
 * 2부: 합성 DXF 파싱 → 측정값 vs ground_truth.json
 * 3부: (인자로 실도면을 주면) 파싱 가능 여부·인벤토리 요약 출력 — 실도면 검증용
 */
'use strict';
const fs = require('fs');
const path = require('path');

const Geometry = require('../../js/takeoff/geometry.js');
const DxfParse = require('../../js/takeoff/dxf_parse.js');
const Inventory = require('../../js/takeoff/inventory.js');

let pass = 0, fail = 0;
function check(name, actual, expected, relTol) {
  const tol = relTol == null ? 1e-9 : relTol;
  const ok = Math.abs(actual - expected) <= Math.max(1e-9, Math.abs(expected) * tol);
  if (ok) { pass++; console.log(`  PASS  ${name}: ${actual}`); }
  else { fail++; console.log(`  FAIL  ${name}: 실제 ${actual} ≠ 기대 ${expected}`); }
}
function checkTrue(name, cond) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}`); }
}

const PI = Math.PI;

// ── 1부: 기하 엔진 (수기 계산 정확해) ─────────────────────────────
console.log('\n[1부] 기하 엔진 단위 검증');

// 반원 bulge=1: (0,0)→(10,0), r=5, 호길이 5π, 활꼴 12.5π
{
  const a = Geometry.bulgeArc({ x: 0, y: 0 }, { x: 10, y: 0 }, 1);
  check('반원 호길이 (5π)', a.arcLength, 5 * PI);
  check('반원 활꼴면적 (12.5π)', a.segmentArea, 12.5 * PI);
  check('반원 반지름', a.radius, 5);
  check('반원 중심 x', a.center.x, 5);
  check('반원 중심 y (CCW는 아래로)', a.center.y, 0);
}

// 90° 호 bulge=tan(22.5°): 현 √2·r, r=1000 → 호길이 500π
{
  const b = Math.tan(PI / 8);
  const a = Geometry.bulgeArc({ x: 0, y: 0 }, { x: 1000, y: 1000 }, b);
  check('90°호 호길이 (500π)', a.arcLength, 500 * PI);
  check('90°호 반지름 (1000)', a.radius, 1000);
}

// 2점 폴리라인 원 (bulge 1,1 / 지름 10): 면적 25π, 둘레 10π
{
  const verts = [{ x: 0, y: 0, bulge: 1 }, { x: 10, y: 0, bulge: 1 }];
  check('2점 원 면적 (25π)', Geometry.polylineArea(verts), 25 * PI);
  check('2점 원 둘레 (10π)', Geometry.polylineLength(verts, true), 10 * PI);
}

// 음수 bulge(CW 반원) 원: 진행 반대편으로 부풀어도 절댓값 면적 동일
{
  const verts = [{ x: 0, y: 0, bulge: -1 }, { x: 10, y: 0, bulge: -1 }];
  check('CW 2점 원 면적 (25π)', Geometry.polylineArea(verts), 25 * PI);
}

// 사각형 10×5: 면적 50, 둘레 30
{
  const verts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }];
  check('사각형 면적', Geometry.polylineArea(verts), 50);
  check('사각형 둘레', Geometry.polylineLength(verts, true), 30);
}

// 반원이 밖으로 붙은 사각형 2000×1000 (bulge=1 한 변): 2e6+125000π
{
  const verts = [
    { x: 0, y: 0 }, { x: 2000, y: 0, bulge: 1 }, { x: 2000, y: 1000 }, { x: 0, y: 1000 },
  ];
  check('사각+반원 면적', Geometry.polylineArea(verts), 2e6 + 125000 * PI);
  check('사각+반원 둘레', Geometry.polylineLength(verts, true), 5000 + 500 * PI);
}

// 반원이 안으로 파인 사각형 (bulge=-1): 2e6−125000π (오목 보정 부호 검증)
{
  const verts = [
    { x: 0, y: 0 }, { x: 2000, y: 0, bulge: -1 }, { x: 2000, y: 1000 }, { x: 0, y: 1000 },
  ];
  check('사각−반원(오목) 면적', Geometry.polylineArea(verts), 2e6 - 125000 * PI);
}

// DXF ARC: r=1000, 0→90°: 500π. 각도 랩어라운드 350→10°: r·20π/180
{
  check('ARC 90° 길이', Geometry.arcLength(1000, 0, 90), 500 * PI);
  check('ARC 랩어라운드(350→10°)', Geometry.arcLength(90, 350, 10), 90 * 20 * PI / 180);
}

// ── 2부: 합성 DXF 정답 대조 ────────────────────────────────────────
console.log('\n[2부] 합성 DXF 파싱·측정 정답 대조');

const outDir = path.join(__dirname, 'out');
const dxfPath = path.join(outDir, 'synthetic.dxf');
if (!fs.existsSync(dxfPath)) {
  console.error('먼저 실행: node tools/spike/gen_dxf.js');
  process.exit(2);
}
const gt = JSON.parse(fs.readFileSync(path.join(outDir, 'ground_truth.json'), 'utf8'));
const doc = DxfParse.parse(fs.readFileSync(dxfPath, 'utf8'));

check('$INSUNITS = 4(mm)', doc.header.insunits, gt.insunits);
checkTrue('레이어 14개 파싱', doc.layers.length === 14);
checkTrue('블록 GATE_VALVE/ELBOW 정의 파싱', !!doc.blocks.GATE_VALVE && !!doc.blocks.ELBOW);
checkTrue('블록 내부 엔티티가 도면 엔티티에 새지 않음',
  doc.blocks.GATE_VALVE.entityCount === 1 &&
  !doc.entities.some(e => e.type === 'CIRCLE' && e.r === 50));

for (const [layer, expected] of Object.entries(gt.lengths)) {
  check(`길이 ${layer}`, Inventory.measureLength(doc, layer).value, expected);
}
for (const [layer, expected] of Object.entries(gt.areas)) {
  check(`면적 ${layer}`, Inventory.measureArea(doc, layer).value, expected);
}
// 면적 소스 필터 (해치/폐합선 이중집계 방지): H-EPOXY는 해치만, A-FLOOR-EPXY는 폴리라인·원만
check('면적소스 hatch: H-EPOXY', Inventory.measureArea(doc, 'H-EPOXY', 'hatch').value, gt.areas['H-EPOXY']);
check('면적소스 polyline: H-EPOXY = 0', Inventory.measureArea(doc, 'H-EPOXY', 'polyline').value, 0);
check('면적소스 hatch: A-FLOOR-EPXY = 0', Inventory.measureArea(doc, 'A-FLOOR-EPXY', 'hatch').value, 0);
check('면적소스 polyline: A-FLOOR-EPXY', Inventory.measureArea(doc, 'A-FLOOR-EPXY', 'polyline').value, gt.areas['A-FLOOR-EPXY']);

check('개수 GATE_VALVE (P-VALVE 한정)', Inventory.measureCount(doc, 'GATE_VALVE', 'P-VALVE').value, gt.counts.GATE_VALVE);
check('개수 ELBOW', Inventory.measureCount(doc, 'ELBOW').value, gt.counts.ELBOW);

// ── 2026-07-07 적대적 리뷰 패치 회귀 ─────────────────────────────
const P = gt.patch2026;
check('HATCH 분리영역 2개 합산 (구버그: 상쇄→4e6)', Inventory.measureArea(doc, 'T-HATCH2', 'hatch').value, P.hatch2Area);
check('HATCH 도넛(구멍 차감)', Inventory.measureArea(doc, 'T-DONUT', 'hatch').value, P.donutArea);
check('수직 입상관 z 길이 (구버그: 0)', Inventory.measureLength(doc, 'M-RISER').value, P.riserLength);
{
  const dup = Inventory.measureLength(doc, 'T-DUP');
  check('중복 LINE 길이 합', dup.value, P.dupLength);
  check('중복 경고 카운트', dup.duplicateCount, P.dupCount);
  checkTrue('중복 경고 문구 생성', Inventory.resultWarnings(dup).some(w => w.includes('중복')));
}
check('배열 삽입(3×2) 개수', Inventory.measureCount(doc, 'GATE_VALVE', 'T-MINSERT').value, P.minsertCount);
check('개수 GATE_VALVE 전체(배열 포함)', Inventory.measureCount(doc, 'GATE_VALVE').value, gt.counts.GATE_VALVE + P.minsertCount);
{
  const sx = Inventory.measureArea(doc, 'T-SELFX', 'polyline');
  checkTrue('자기교차 폐합선 → 근사 플래그', sx.approxCount >= 1);
}
{
  const pipe = Inventory.measureLength(doc, 'M-PIPE-CW');
  check('불가시(60=1) 엔티티 측정 제외', pipe.value, gt.lengths['M-PIPE-CW']);
  checkTrue('불가시 제외 사실 보고', pipe.invisibleSkipped === 1);
}

const inv = Inventory.buildInventory(doc);
{
  const frozen = inv.layers.filter(L => L.hidden).map(L => L.name).sort();
  checkTrue('동결/꺼진 레이어 인식', JSON.stringify(frozen) === JSON.stringify(P.frozenLayers.slice().sort()));
  const fl = inv.layers.find(L => L.name === 'T-FROZEN');
  checkTrue('동결 레이어는 수량 합계 제외(통계만)', fl && fl.totalLength === 0 && fl.counts.LINE === 1);
  const ml = Inventory.measureLength(doc, 'T-FROZEN');
  checkTrue('동결 레이어 직접 측정 시 경고 플래그', ml.hiddenLayer === true);
}

checkTrue('DIMENSION 실측 3000 추출', inv.dimensions.some(d => d.measurement === gt.dimension));
checkTrue(`TEXT "${gt.textIncludes}" 추출`, inv.texts.some(t => t.text.includes(gt.textIncludes)));
checkTrue('MTEXT \\P → 줄바꿈 정제', inv.texts.some(t => t.text.includes('배관 평면도\n축척 1:100')));

// 단위 환산: mm 길이 → m, mm² → m²
check('단위환산 mm→m', Inventory.unitFactor('mm', 1), 0.001);
check('단위환산 mm²→m²', Inventory.unitFactor('mm', 2), 1e-6);

// ── 3부: 실도면 스모크 (인자로 전달 시) ───────────────────────────
const extra = process.argv.slice(2);
if (extra.length) {
  console.log('\n[3부] 실도면 스모크 테스트');
  for (const f of extra) {
    try {
      const raw = fs.readFileSync(f);
      let textData = raw.toString('utf8');
      if (textData.includes('�')) textData = new TextDecoder('euc-kr').decode(raw);
      const d = DxfParse.parse(textData);
      const v = Inventory.buildInventory(d);
      console.log(`  OK  ${f}`);
      console.log(`      레이어 ${d.layers.length}, 엔티티 ${d.entities.length}, ` +
        `블록종류 ${v.blocks.length}, 치수 ${v.dimensions.length}, 문자 ${v.texts.length}, ` +
        `경고 ${d.warnings.length}, 스킵 ${JSON.stringify(d.stats.skipped)}`);
      for (const L of v.layers.slice(0, 15)) {
        console.log(`      [${L.name}] ${JSON.stringify(L.counts)} 길이합 ${Math.round(L.totalLength)} 면적합 ${Math.round(L.totalArea)}`);
      }
    } catch (e) {
      console.log(`  FAIL ${f}: ${e.message}`);
      fail++;
    }
  }
}

// ── 결과 ───────────────────────────────────────────────────────────
console.log(`\n결과: PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);
