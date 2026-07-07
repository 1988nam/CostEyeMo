/**
 * 합성 DXF 생성기 — 정답(ground truth)을 해석적으로 아는 테스트 도면을 만든다.
 *
 * 실행: node tools/spike/gen_dxf.js
 * 출력: tools/spike/out/synthetic.dxf, tools/spike/out/ground_truth.json
 *       sample/site_change.dxf (대시보드 데모용 복사본)
 *
 * 도면 구성 (단위 mm, $INSUNITS=4):
 *  - M-PIPE-CW   : 배관 런 — LINE 2본 + 90°엘보 포함 LWPOLYLINE + ARC. 총 8000+1000π
 *  - A-FLOOR-EPXY: 면적 — 6000×4000 사각 + 2점 원형 폴리라인(r1000) + CIRCLE(r500)
 *  - T-TEST      : 한 변이 반원(bulge=1)인 사각형 — bulge 면적/길이 보정 검증
 *  - H-EPOXY     : SOLID HATCH (폴리라인 경계 3000×2000)
 *  - P-VALVE     : GATE_VALVE 블록 INSERT ×5 (+ M-PIPE-CW 에 ELBOW ×2)
 *  - A-ANNO      : TEXT/MTEXT/DIMENSION(실측 3000)
 */
'use strict';
const fs = require('fs');
const path = require('path');

const rows = [];
function tag(code, value) { rows.push(String(code), String(value)); }

let handleSeq = 0x100;
function handle() { return (handleSeq++).toString(16).toUpperCase(); }

function line(layer, x1, y1, x2, y2, z1, z2, invisible) {
  tag(0, 'LINE'); tag(5, handle()); tag(8, layer);
  if (invisible) tag(60, 1);
  tag(10, x1); tag(20, y1); tag(30, z1 || 0);
  tag(11, x2); tag(21, y2); tag(31, z2 || 0);
}

function lwpolyline(layer, closed, verts) {
  tag(0, 'LWPOLYLINE'); tag(5, handle()); tag(8, layer);
  tag(90, verts.length); tag(70, closed ? 1 : 0);
  for (const v of verts) {
    tag(10, v.x); tag(20, v.y);
    if (v.bulge) tag(42, v.bulge);
  }
}

function arc(layer, cx, cy, r, a1, a2) {
  tag(0, 'ARC'); tag(5, handle()); tag(8, layer);
  tag(10, cx); tag(20, cy); tag(30, 0); tag(40, r); tag(50, a1); tag(51, a2);
}

function circle(layer, cx, cy, r) {
  tag(0, 'CIRCLE'); tag(5, handle()); tag(8, layer);
  tag(10, cx); tag(20, cy); tag(30, 0); tag(40, r);
}

function insert(layer, name, x, y, cols, rows) {
  tag(0, 'INSERT'); tag(5, handle()); tag(8, layer);
  tag(2, name); tag(10, x); tag(20, y); tag(30, 0);
  if (cols || rows) { // 배열 삽입 (MINSERT 계열)
    tag(70, cols || 1); tag(71, rows || 1); tag(44, 500); tag(45, 500);
  }
}

function text(layer, x, y, h, value) {
  tag(0, 'TEXT'); tag(5, handle()); tag(8, layer);
  tag(10, x); tag(20, y); tag(30, 0); tag(40, h); tag(1, value);
}

function mtext(layer, x, y, h, value) {
  tag(0, 'MTEXT'); tag(5, handle()); tag(8, layer);
  tag(10, x); tag(20, y); tag(30, 0); tag(40, h); tag(1, value);
}

function dimension(layer, measurement) {
  tag(0, 'DIMENSION'); tag(5, handle()); tag(8, layer);
  tag(10, 0); tag(20, 0); tag(30, 0);
  tag(1, ''); // 오버라이드 없음
  tag(42, measurement);
}

function hatchRects(layer, rects) {
  tag(0, 'HATCH'); tag(5, handle()); tag(8, layer);
  tag(10, 0); tag(20, 0); tag(30, 0);        // elevation point
  tag(210, 0); tag(220, 0); tag(230, 1);     // extrusion +Z
  tag(2, 'SOLID'); tag(70, 1); tag(71, 0);
  tag(91, rects.length);
  for (const [x1, y1, x2, y2] of rects) {
    tag(92, 3);            // external(1) + polyline(2)
    tag(72, 0);            // has bulge = no
    tag(73, 1);            // closed
    tag(93, 4);
    tag(10, x1); tag(20, y1);
    tag(10, x2); tag(20, y1);
    tag(10, x2); tag(20, y2);
    tag(10, x1); tag(20, y2);
    tag(97, 0);            // 경계 참조 없음
  }
}
const hatchRect = (layer, x1, y1, x2, y2) => hatchRects(layer, [[x1, y1, x2, y2]]);

// ── 문서 골격 ──────────────────────────────────────────────────────
tag(0, 'SECTION'); tag(2, 'HEADER');
tag(9, '$ACADVER'); tag(1, 'AC1027');
tag(9, '$INSUNITS'); tag(70, 4); // mm
tag(0, 'ENDSEC');

tag(0, 'SECTION'); tag(2, 'TABLES');
tag(0, 'TABLE'); tag(2, 'LAYER'); tag(70, 7);
for (const [name, color, flags] of [
  ['M-PIPE-CW', 5, 0], ['A-FLOOR-EPXY', 3, 0], ['T-TEST', 1, 0],
  ['H-EPOXY', 2, 0], ['P-VALVE', 6, 0], ['A-ANNO', 7, 0],
  ['T-HATCH2', 4, 0], ['T-DONUT', 4, 0], ['M-RISER', 5, 0],
  ['T-SELFX', 1, 0], ['T-DUP', 1, 0], ['T-MINSERT', 6, 0],
  ['T-FROZEN', 8, 1],   // 동결 레이어 (flags bit1)
  ['T-OFF', -3, 0],     // 꺼진 레이어 (62 음수)
]) {
  tag(0, 'LAYER'); tag(2, name); tag(70, flags); tag(62, color); tag(6, 'Continuous');
}
tag(0, 'ENDTAB');
tag(0, 'ENDSEC');

tag(0, 'SECTION'); tag(2, 'BLOCKS');
for (const bname of ['GATE_VALVE', 'ELBOW']) {
  tag(0, 'BLOCK'); tag(8, '0'); tag(2, bname); tag(70, 0);
  tag(10, 0); tag(20, 0); tag(30, 0); tag(3, bname);
  tag(0, 'CIRCLE'); tag(8, '0'); tag(10, 0); tag(20, 0); tag(30, 0); tag(40, 50);
  tag(0, 'ENDBLK'); tag(8, '0');
}
tag(0, 'ENDSEC');

tag(0, 'SECTION'); tag(2, 'ENTITIES');

// M-PIPE-CW: 3000 + 2000 + (3000 + r1000 90°호) + r1000 90°호 = 8000 + 1000π
line('M-PIPE-CW', 0, 0, 3000, 0);
line('M-PIPE-CW', 3000, 0, 3000, 2000);
const BULGE_90 = Math.tan(Math.PI / 8); // 90°호의 bulge = tan(θ/4)
lwpolyline('M-PIPE-CW', false, [
  { x: 5000, y: 0 },
  { x: 8000, y: 0, bulge: BULGE_90 }, // (8000,0)→(9000,1000) r=1000 90° 호
  { x: 9000, y: 1000 },
]);
arc('M-PIPE-CW', 0, 5000, 1000, 0, 90);

// A-FLOOR-EPXY: 24e6 + (r1000 원 폴리라인) 1e6π + (r500 CIRCLE) 0.25e6π
lwpolyline('A-FLOOR-EPXY', true, [
  { x: 0, y: -10000 }, { x: 6000, y: -10000 }, { x: 6000, y: -6000 }, { x: 0, y: -6000 },
]);
lwpolyline('A-FLOOR-EPXY', true, [
  { x: 10000, y: -8000, bulge: 1 }, { x: 12000, y: -8000, bulge: 1 }, // 지름 2000 원
]);
circle('A-FLOOR-EPXY', 15000, -8000, 500);

// T-TEST: 한 변이 반원인 사각형 — 면적 2e6 + 125000π, 둘레 5000 + 500π
lwpolyline('T-TEST', true, [
  { x: 0, y: 12000 },
  { x: 2000, y: 12000, bulge: 1 }, // (2000,12000)→(2000,13000) 반원, 바깥(+x)으로
  { x: 2000, y: 13000 },
  { x: 0, y: 13000 },
]);

// H-EPOXY: SOLID 해치 3000×2000 = 6e6
hatchRect('H-EPOXY', 20000, 0, 23000, 2000);

// P-VALVE: GATE_VALVE ×5, M-PIPE-CW 위 ELBOW ×2 (이름+레이어 필터 검증)
for (let k = 0; k < 5; k++) insert('P-VALVE', 'GATE_VALVE', 500 + k * 700, 2000);
insert('M-PIPE-CW', 'ELBOW', 3000, 0);
insert('M-PIPE-CW', 'ELBOW', 8000, 0);

// A-ANNO
text('A-ANNO', 100, 2600, 250, '동관 15A');
mtext('A-ANNO', 100, 3200, 250, '배관 평면도\\P축척 1:100');
dimension('A-ANNO', 3000);

// ── 적대적 리뷰 회귀 테스트용 도형 (2026-07-07 패치) ──────────────
// T-HATCH2: 한 해치에 분리 영역 2개 (3000×2000 + 2000×1000 = 8e6) — 구 로직은 4e6로 오산
hatchRects('T-HATCH2', [[30000, 0, 33000, 2000], [35000, 0, 37000, 1000]]);
// T-DONUT: 외곽 4000×3000 − 구멍 1000×1000 = 11e6
hatchRects('T-DONUT', [[30000, 5000, 34000, 8000], [31000, 6000, 32000, 7000]]);
// M-RISER: 수직 입상관 (z 3000) — z 무시 시 길이 0
line('M-RISER', 40000, 0, 40000, 0, 0, 3000);
// T-SELFX: 자기교차(나비꼴) 폐합 폴리라인 — 신발끈 상쇄 → 근사 플래그 필수
lwpolyline('T-SELFX', true, [
  { x: 45000, y: 0 }, { x: 46000, y: 0 }, { x: 45000, y: 1000 }, { x: 46000, y: 1000 },
]);
// T-DUP: 완전중복 LINE 2개 (이중집계 경고 검출용)
line('T-DUP', 50000, 0, 51000, 0);
line('T-DUP', 50000, 0, 51000, 0);
// T-MINSERT: 배열 삽입 3×2 = 6개
insert('T-MINSERT', 'GATE_VALVE', 55000, 0, 3, 2);
// 불가시 엔티티(60=1): M-PIPE-CW 위 999mm — 측정 제외 + invisibleSkipped 집계돼야 함
line('M-PIPE-CW', 60000, 0, 60999, 0, 0, 0, true);
// 동결/꺼진 레이어 위 도형 — 인벤토리 합계 제외 대상
line('T-FROZEN', 0, 20000, 5000, 20000);
line('T-OFF', 0, 21000, 4000, 21000);

tag(0, 'ENDSEC');
tag(0, 'EOF');

// ── 저장 ───────────────────────────────────────────────────────────
const outDir = path.join(__dirname, 'out');
fs.mkdirSync(outDir, { recursive: true });
const dxf = rows.join('\n') + '\n';
fs.writeFileSync(path.join(outDir, 'synthetic.dxf'), dxf, 'utf8');

const PI = Math.PI;
const groundTruth = {
  units: 'mm',
  insunits: 4,
  lengths: {
    'M-PIPE-CW': 8000 + 1000 * PI,
    'T-TEST': 5000 + 500 * PI,
  },
  areas: {
    'A-FLOOR-EPXY': 24e6 + 1.25e6 * PI,
    'T-TEST': 2e6 + 125000 * PI,
    'H-EPOXY': 6e6,
  },
  counts: {
    GATE_VALVE: 5,
    ELBOW: 2,
  },
  patch2026: { // 적대적 리뷰 회귀 정답
    hatch2Area: 8e6,
    donutArea: 11e6,
    riserLength: 3000,
    dupLength: 2000, dupCount: 1,
    minsertCount: 6,
    frozenLayers: ['T-FROZEN', 'T-OFF'],
  },
  dimension: 3000,
  textIncludes: '동관 15A',
};
fs.writeFileSync(path.join(outDir, 'ground_truth.json'), JSON.stringify(groundTruth, null, 2), 'utf8');

// 대시보드 데모용 복사본
const sampleDir = path.join(__dirname, '..', '..', 'sample');
fs.mkdirSync(sampleDir, { recursive: true });
fs.writeFileSync(path.join(sampleDir, 'site_change.dxf'), dxf, 'utf8');

console.log('생성 완료:');
console.log('  tools/spike/out/synthetic.dxf');
console.log('  tools/spike/out/ground_truth.json');
console.log('  sample/site_change.dxf');
