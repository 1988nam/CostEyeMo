/**
 * 표준품셈 PDF → 구조화 DB ETL (Phase 2)
 *
 * 실행: node tools/pumsem-etl/etl.js [PDF경로]
 *   기본 입력: data/raw/pumsem_2026_gaejeong.pdf (2026 적용 개정안)
 * 출력:
 *   data/pumsem/pumsem_draft.json  — 구조화 초안 (검수 전 — 그대로 실무 사용 금지)
 *   data/pumsem/review.csv         — 사람 검수 대상 목록 (모호/파싱실패 행)
 *
 * 원칙 (DESIGN.md §8): 모호한 숫자는 추측하지 않는다.
 *  - pdf 텍스트에서 표 컬럼이 붙어 나오는 경우("0.050.060.07"), 균일폭 패턴일 때만 분해.
 *  - 그 외는 raw 보존 + needsReview 플래그 → review.csv 로 사람에게 넘긴다.
 *  - 개정안 PDF는 현행/개정 표가 중복 수록되므로 같은 코드의 출현마다 variant 번호를 붙인다.
 *    어느 variant가 개정(2026)인지 확정은 검수 단계의 사람 몫.
 *  - 부문·장 귀속은 간지 페이지("- [공통] 제1장 적용기준 -")에서 추적, 레코드에 PDF 페이지 기록.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const pdf = require('pdf-parse');

const INPUT = process.argv[2] || path.join(__dirname, '..', '..', 'data', 'raw', 'pumsem_2026_gaejeong.pdf');
const OUT_DIR = path.join(__dirname, '..', '..', 'data', 'pumsem');

// 직종 사전 — 행 앵커 (공백 제거 후 매칭)
const TRADES = [
  '작업반장', '보통인부', '특별인부', '비계공', '형틀목공', '건축목공', '목공',
  '콘크리트공', '철근공', '철골공', '용접공', '미장공', '방수공', '도장공',
  '조적공', '타일공', '석공', '할석공', '착암공', '보링공', '화약취급공',
  '배관공', '덕트공', '보온공', '기계설비공', '전공', '내선전공', '통신외선공', '통신내선공',
  '내장공', '유리공', '창호공', '지붕잇기공', '방음공', '줄눈공', '연마공',
  '포장공', '조경공', '벌목부', '잠수부', '궤도공', '건설기계운전사', '크레인운전사',
  '준설선기관사', '준설선운전사', '기관사', '선원', '플랜트배관공', '플랜트용접공',
  '제철축로공', '비파괴시험공', '측량사', '측량기사', '측량조수', '콘크리트믹서운전사',
];
const TRADE_KEYS = TRADES.map(t => t.replace(/\s/g, '')).sort((a, b) => b.length - a.length);

const norm = s => s.replace(/[\s ]/g, '');

/**
 * 붙어 나온 숫자열 분해 — 균일폭 패턴일 때만. 실패 시 null (검수행).
 * 적대적 리뷰 반영 가드:
 *  - 단일 값은 3자리 정수까지만 (품 계수 맥락 — "5545" 같은 두 열 연접의 단일값 오인 차단)
 *  - 분해 결과 5개 이상이면 null — 현행/개정 좌우 병기 표가 한 줄로 병합된 오염 의심
 *    (규격 구간 밴드는 통상 2~4열)
 */
function splitNumbers(raw) {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,3}(\.\d{1,4})?$/.test(s)) return [parseFloat(s)]; // 단일 값
  for (const [re, w] of [
    [/^(0\.\d{2})+$/, 4], [/^(0\.\d{3})+$/, 5],
    [/^(\d\.\d{2})+$/, 4], [/^(\d\.\d{1})+$/, 3],
  ]) {
    if (re.test(s) && s.length % w === 0) {
      const out = [];
      for (let i = 0; i < s.length; i += w) out.push(parseFloat(s.slice(i, i + w)));
      if (out.length > 4) return null; // 좌우 병기 병합 의심 — 사람 검수
      return out;
    }
  }
  return null; // 정수 연접("554540") 등 모호 — 사람 검수
}

/** 인력품 행 해석: "비  계  공설치, 해체인0.050.060.07" */
function parseLaborLine(line) {
  const flat = norm(line);
  const trade = TRADE_KEYS.find(t => flat.startsWith(t));
  if (!trade) return null;
  // 마지막 '인' 단위 문자 뒤 숫자열 (규격 텍스트에 '인'이 들어갈 수 있어 뒤에서 찾음)
  const m = flat.match(/^(.+?)(인|명)((?:\d|\.)*)$/);
  if (!m) return null;
  const head = m[1]; // trade + 규격
  const spec = head.slice(trade.length);
  const rawNums = m[3];
  const values = rawNums ? splitNumbers(rawNums) : null;
  return {
    trade,
    spec: spec || '',
    unit: '인',
    values: values || null,
    raw: line.trim(),
    needsReview: values === null,
  };
}

/** [주]에서 경비율 추출: "공구손료 및 경장비…인력품의 2%로 계상" */
function extractExpenseRule(notes) {
  for (const n of notes) {
    const m = n.match(/인력품의\s*([\d.]+)\s*%/);
    if (m) return { type: 'laborPct', pct: parseFloat(m[1]) };
  }
  return null;
}

/** pdf-parse 기본 렌더러와 동일한 y좌표 행 병합 — 페이지별 텍스트 확보 */
function renderPage(pageData) {
  return pageData.getTextContent().then(tc => {
    let lastY = null, text = '';
    for (const item of tc.items) {
      if (lastY === item.transform[5] || lastY === null) text += item.str;
      else text += '\n' + item.str;
      lastY = item.transform[5];
    }
    return text;
  });
}

async function main() {
  const pageTexts = [];
  await pdf(fs.readFileSync(INPUT), {
    pagerender: pd => renderPage(pd).then(t => { pageTexts.push(t); return t; }),
  });

  const CODE_RE = /^\s*(\d{1,2}-\d{1,2}-\d{1,2})\s+(.+)$/;
  const BASIS_RE = /^\s*[(（]([^)）]{1,12}당)[)）]\s*$/;
  // 간지 페이지: "- [공통] 제1장 적용기준 -"
  const DIVIDER_RE = /^-?\[(공통|토목|건축|기계설비|유지관리)\]제(\d+)장(.{1,30}?)-?$/;

  const records = [];
  const seen = {}; // code → variant count
  let cur = null;
  let curChapter = '', curPart = '';

  const flush = () => {
    if (!cur) return;
    cur.expenseRule = extractExpenseRule(cur.notes);
    records.push(cur);
    cur = null;
  };

  pageTexts.forEach((pageText, pageIdx) => {
    // 간지 페이지 → 부문·장 갱신 (짧은 페이지 전체가 간지)
    const flatPage = norm(pageText);
    if (flatPage.length < 60) {
      const div = flatPage.match(DIVIDER_RE);
      if (div) {
        flush();
        curPart = div[1] + '부문';
        curChapter = `제${div[2]}장 ${div[3].trim()}`;
        return;
      }
    }
    if (pageIdx < 2) return; // 표지·목차

    for (const lineRaw of pageText.split('\n')) {
      const line = lineRaw.trimEnd();
      if (!line.trim()) continue;

      const code = line.match(CODE_RE);
      if (code && code[2].length < 60) {
        flush();
        const c = code[1];
        seen[c] = (seen[c] || 0) + 1;
        const title = code[2].trim();
        const tags = [];
        const tagM = title.match(/[(（]('[^)）]*)[)）]\s*$/); // ('16년 신설) 등
        if (tagM) tags.push(tagM[1]);
        cur = {
          code: c,
          variant: seen[c],           // 개정안은 현행/개정 중복 수록 → 1,2,…
          title: title.replace(/[(（]'[^)）]*[)）]\s*$/, '').trim(),
          tags,
          part: curPart,
          chapter: curChapter,
          page: pageIdx + 1,          // 근거 추적용 PDF 페이지
          basis: null,                // (㎡당) 등 — 수량 기준
          labor: [],
          notes: [],
          needsReview: false,
        };
        continue;
      }
      if (!cur) continue;

      const basis = line.match(BASIS_RE);
      if (basis && !cur.basis) { cur.basis = basis[1]; continue; }

      if (/^\s*\[?주\]?/.test(line) || (cur.notes.length && /^\s*[①-⑮–\-※]/.test(line))) {
        cur.notes.push(line.trim());
        continue;
      }

      const labor = parseLaborLine(line);
      if (labor) {
        cur.labor.push(labor);
        if (labor.needsReview) cur.needsReview = true;
      }
    }
  });
  flush();

  // 인력품이 하나도 없는 레코드는 별도 분류(설명/총칙 항목)
  const withLabor = records.filter(r => r.labor.length > 0);
  const needsReview = withLabor.filter(r => r.needsReview);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = {
    meta: {
      source: path.basename(INPUT),
      note: '검수 전 초안 — 실무 사용 금지. review.csv 검수 후 승격할 것. ' +
        '개정안 PDF는 같은 코드가 현행/개정 variant로 중복됨 — 검수 시 2026 적용본 variant만 남길 것.',
      extracted: { total: records.length, withLabor: withLabor.length, needsReview: needsReview.length },
    },
    records: withLabor,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'pumsem_draft.json'), JSON.stringify(out, null, 2), 'utf8');
  // 대시보드용 JS 번들 (file:// 실행 호환 — fetch 불가 환경 대비)
  fs.writeFileSync(path.join(OUT_DIR, 'pumsem_db.js'),
    '// 자동생성 (tools/pumsem-etl/etl.js) — 직접 수정 금지\n' +
    'window.PUMSEM_DB = ' + JSON.stringify(out) + ';\n', 'utf8');

  // 검수 CSV
  const esc = s => /[",\n]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : s;
  const csvRows = [['코드', 'variant', '품명', '부문', '기준', 'PDF쪽', '직종', '규격', '원문(raw)', '해석값', '검수결과(수기입력)']];
  for (const r of withLabor) {
    for (const L of r.labor) {
      if (!L.needsReview) continue;
      csvRows.push([r.code, r.variant, r.title, r.part, r.basis || '', r.page, L.trade, L.spec, L.raw, '', '']);
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, 'review.csv'),
    '﻿' + csvRows.map(row => row.map(esc).join(',')).join('\r\n'), 'utf8');

  const parts = {};
  for (const r of withLabor) parts[r.part || '(미상)'] = (parts[r.part || '(미상)'] || 0) + 1;
  console.log('부문별 품 항목:', JSON.stringify(parts));
  console.log(`품 항목(제목 인식): ${records.length}`);
  console.log(`  ├ 인력품 추출 성공: ${withLabor.length}`);
  console.log(`  ├ 인력행 총 ${withLabor.reduce((s, r) => s + r.labor.length, 0)}행, ` +
    `자동해석 ${withLabor.reduce((s, r) => s + r.labor.filter(l => !l.needsReview).length, 0)}행, ` +
    `검수필요 ${withLabor.reduce((s, r) => s + r.labor.filter(l => l.needsReview).length, 0)}행`);
  console.log(`  └ 검수필요 품 항목: ${needsReview.length}`);
  console.log('출력: data/pumsem/pumsem_draft.json, data/pumsem/review.csv');
}

main().catch(e => { console.error(e); process.exit(1); });
