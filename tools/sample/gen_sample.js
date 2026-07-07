/**
 * 데모용 샘플 내역서(xlsx) + 기준단가(csv) 생성
 * — sample/site_change.dxf (합성 도면)와 수량이 대응되도록 설계.
 *
 * 실행: node tools/spike/gen_dxf.js && node tools/sample/gen_sample.js
 *
 * 의도된 시나리오:
 *   동관(THP)     : 수량·단가 모두 적정
 *   게이트밸브     : 수량 적정, 단가 +40.6% 과다
 *   엘보          : 수량 +50% 과다, 단가 적정
 *   에폭시 도장    : 수량 +25.3% 과다, 단가 적정
 *   바닥 하드너    : 수량·단가 적정
 *   잡철물 제작설치 : 도면 산출 불가(식) + 검산 오류 → 근거부족 + ⚠
 */
'use strict';
const path = require('path');
const fs = require('fs');
const XLSX = require('../../vendor/xlsx.full.min.js');

const rows = [
  ['공종', '품명', '규격', '단위', '당초수량', '변경수량', '재료비', '노무비', '경비', '합계단가', '금액', '비고'],
  ['기계설비', '동관(THP)', '15A', 'm', 8, 12, 4200, 6800, 300, 11300, 135600, '도면 M-201, 할증 5%'],
  ['기계설비', '게이트밸브', '15A', '개', 3, 5, 42000, 2800, 200, 45000, 225000, '도면 M-201'],
  ['기계설비', '엘보', '15A', '개', 2, 3, 900, 250, 50, 1200, 3600, '도면 M-201'],
  ['건축', '에폭시 도장', 't3.0', '㎡', 20, 35, 9500, 8300, 700, 18500, 647500, '도면 A-101'],
  ['건축', '바닥 하드너', '-', '㎡', 0, 6.2, 5200, 2500, 300, 8000, 49600, '도면 A-101'],
  ['공통', '잡철물 제작설치', '-', '식', 1, 1, 350000, 130000, 20000, 500000, 450000, '검산오류 데모'],
];

const ws = XLSX.utils.aoa_to_sheet(rows);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, '설계변경내역');

const outDir = path.join(__dirname, '..', '..', 'sample');
fs.mkdirSync(outDir, { recursive: true });
// 브라우저 스탠드얼론 빌드는 Node에서 writeFile 불가 → buffer로 직접 저장
const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
fs.writeFileSync(path.join(outDir, 'sample_naeyeok.xlsx'), buf);

const csv = [
  '품명,규격,단위,기준단가,출처',
  '동관(THP),15A,m,11000,물가정보 2026-06 p.212',
  '게이트밸브,15A,개,32000,조달청 가격정보 2026상',
  '엘보,15A,개,1150,물가정보 2026-06 p.214',
  '에폭시 도장,t3.0,㎡,17800,표준품셈 일위대가 재구성',
  '바닥 하드너,,㎡,8200,물가정보 2026-06 p.305',
].join('\r\n');
fs.writeFileSync(path.join(outDir, 'ref_prices.csv'), '﻿' + csv, 'utf8');

console.log('생성 완료:');
console.log('  sample/sample_naeyeok.xlsx');
console.log('  sample/ref_prices.csv');
