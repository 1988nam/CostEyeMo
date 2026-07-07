/**
 * CostEyeMo — 컨트롤러 (다챙이 main.js 패턴: 상태 + 단계별 렌더)
 * 5단계 마법사: ①내역서 → ②도면 → ③매핑승인 → ④기준단가 → ⑤판정표
 */
(function () {
  'use strict';

  const S = {
    wb: null, sheetName: null, sheet: null, header: null, headers: [], colMapping: {},
    items: [],
    doc: null, inventory: null, renderer: null, drawingUnit: 'mm',
    takeoff: [],
    mappings: [],
    quantities: {},
    refRecords: [],
    verdicts: null,
  };

  const $ = id => document.getElementById(id);
  const esc = s => (s == null ? '' : String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
  const fmt = (n, d) => (n == null ? '—' : Number(n).toLocaleString('ko-KR', {
    maximumFractionDigits: d == null ? 2 : d,
  }));

  function unlock(stepId, on) {
    $(stepId).classList.toggle('locked', !on);
  }
  function maybeUnlockMapping() {
    const ready = S.items.length > 0 && !!S.doc;
    unlock('step3', ready);
    if (ready && !S.mappings.length) initMappings();
  }

  // ── ① 내역서 ─────────────────────────────────────────────────────

  $('file-excel').addEventListener('change', async ev => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      S.wb = ExcelIngest.loadWorkbook(buf);
      const sel = $('sheet-select');
      sel.innerHTML = S.wb.sheetNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
      sel.style.display = S.wb.sheetNames.length > 1 ? '' : 'none';
      loadSheet(S.wb.sheetNames[0]);
    } catch (e) {
      alert('내역서 읽기 실패: ' + e.message);
    }
  });
  $('sheet-select').addEventListener('change', ev => loadSheet(ev.target.value));

  function loadSheet(name) {
    S.sheetName = name;
    const { rows, merges } = S.wb.readSheet(name);
    S.sheet = ExcelIngest.fillMerged(rows, merges);
    S.header = ExcelIngest.detectHeader(S.sheet);
    if (!S.header) {
      $('col-mapping').innerHTML = '<p class="warn-box">헤더 행을 찾지 못했습니다. 품명/단위/수량 컬럼이 있는 시트인지 확인해 주세요.</p>';
      $('st1').textContent = '헤더 탐지 실패';
      return;
    }
    S.headers = ExcelIngest.effectiveHeaders(S.sheet, S.header);
    S.colMapping = ExcelIngest.autoMapColumns(S.headers);
    renderColMapping();
  }

  function renderColMapping() {
    const opts = colSel => ['<option value="">(없음)</option>']
      .concat(S.headers.map((h, c) => h
        ? `<option value="${c}" ${colSel === c ? 'selected' : ''}>${esc(h)} (${c + 1}열)</option>` : ''))
      .join('');
    $('col-mapping').innerHTML = `
      <p class="muted">헤더 ${S.header.row + 1}행${S.header.depth === 2 ? ' (2행 헤더)' : ''} 자동 탐지 — 컬럼 매핑을 확인·수정한 뒤 추출하세요.</p>
      <div class="table-wrap"><table><tr>
        ${ExcelIngest.FIELDS.map(fld => `<th>${fld.label}${fld.required ? ' *' : ''}</th>`).join('')}
      </tr><tr>
        ${ExcelIngest.FIELDS.map(fld =>
          `<td><select data-field="${fld.id}">${opts(S.colMapping[fld.id])}</select></td>`).join('')}
      </tr></table></div>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="btn-extract">항목 추출</button></div>`;

    $('col-mapping').querySelectorAll('select[data-field]').forEach(sel => {
      sel.addEventListener('change', () => {
        const fld = sel.getAttribute('data-field');
        if (sel.value === '') delete S.colMapping[fld];
        else S.colMapping[fld] = parseInt(sel.value, 10);
      });
    });
    $('btn-extract').addEventListener('click', extractItems);
  }

  function extractItems() {
    for (const fld of ExcelIngest.FIELDS) {
      if (fld.required && S.colMapping[fld.id] == null) {
        alert(`필수 컬럼 미지정: ${fld.label}`);
        return;
      }
    }
    S.items = ExcelIngest.extractItems(S.sheet, S.header, S.colMapping);
    S.mappings = []; S.quantities = {}; S.verdicts = null;
    renderItemsTable();
    $('st1').textContent = `${S.items.length}개 항목`;
    maybeUnlockMapping();
    unlock('step4', S.items.length > 0);
    renderRefTable();
  }

  function renderItemsTable() {
    if (!S.items.length) {
      $('items-table').innerHTML = '<p class="warn-box">추출된 항목이 없습니다. 컬럼 매핑을 확인하세요.</p>';
      return;
    }
    const failed = S.items.filter(i => i.checkFailed).length;
    $('items-table').innerHTML = `
      ${failed ? `<p class="warn-box">⚠ 검산(수량×단가≈금액) 불일치 ${failed}건 — 판정 시 검토요망으로 상향됩니다.</p>` : ''}
      <div class="table-wrap"><table>
        <tr><th>행</th><th>공종</th><th>품명</th><th>규격</th><th>단위</th>
            <th>수량(전)</th><th>수량(후)</th><th>단가합계</th><th>금액</th><th>검산</th></tr>
        ${S.items.map(i => `<tr>
          <td>${i.row}</td><td>${esc(i.trade)}</td><td>${esc(i.name)}</td><td>${esc(i.spec)}</td>
          <td>${esc(i.unit)}</td>
          <td class="num">${fmt(i.qtyBefore)}</td><td class="num">${fmt(i.qtyAfter)}</td>
          <td class="num">${fmt(i.unitPrice.total, 0)}${i.partialPrice ? ' <span class="badge v-검토요망" title="재료비/노무비/경비 일부가 빈 채 합산된 단가">부분합</span>' : ''}</td><td class="num">${fmt(i.amount, 0)}</td>
          <td>${i.checkFailed ? '⚠' : '✓'}</td>
        </tr>`).join('')}
      </table></div>`;
  }

  // ── ② 도면 ───────────────────────────────────────────────────────

  async function decodeDxf(buf) {
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) {
      try { text = new TextDecoder('euc-kr').decode(buf); } catch (e) { /* utf-8 유지 */ }
    }
    return text;
  }

  /** DXF 버퍼 로드 (파일 업로드·Drive 복원 공용) */
  async function loadDxf(buf) {
    S.doc = DxfParse.parse(await decodeDxf(buf));
    S.inventory = Inventory.buildInventory(S.doc);

    const unit = DxfParse.INSUNITS[S.doc.header.insunits];
    S.drawingUnit = unit || CosteyemoConfig.get().DEFAULT_DRAWING_UNIT || 'mm';
    $('unit-select').value = S.drawingUnit;

    const canvas = $('dxf-canvas');
    canvas.width = canvas.clientWidth;
    canvas.height = 460;
    S.renderer = DxfRender.create(canvas, S.doc);
    $('btn-fit').style.display = '';

    renderInventory(unit);
    $('st2').textContent = `엔티티 ${S.doc.entities.length} / 레이어 ${S.doc.layers.length}`;

    // 도면 only 모드: 내역서 없이도 산출표 사용 가능
    unlock('step-takeoff', true);
    generateTakeoff();
    renderTakeoffTable();
  }

  $('file-dxf').addEventListener('change', async ev => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      await loadDxf(await f.arrayBuffer());
      S.mappings = [];
      maybeUnlockMapping();
    } catch (e) {
      alert('도면 읽기 실패: ' + e.message);
    }
  });
  $('unit-select').addEventListener('change', ev => { S.drawingUnit = ev.target.value; });
  $('btn-fit').addEventListener('click', () => S.renderer && S.renderer.fit());

  /** 단위 오인 자동 검출: DIMENSION 실측 중앙값이 선택 단위와 크게 어긋나면 경고 */
  function unitSanityWarning() {
    const ms = S.inventory.dimensions.map(d => d.measurement).filter(v => v > 0).sort((a, b) => a - b);
    if (!ms.length) return null;
    const median = ms[Math.floor(ms.length / 2)];
    if (S.drawingUnit === 'mm' && median < 100) {
      return `⚠ 치수(DIMENSION) 중앙값이 ${fmt(median, 2)} — 도면이 m 단위로 그려졌을 가능성이 높습니다. 단위를 확인하세요 (mm 오인 시 길이 1,000배 오류).`;
    }
    if (S.drawingUnit === 'm' && median > 1000) {
      return `⚠ 치수(DIMENSION) 중앙값이 ${fmt(median, 0)} — 도면이 mm 단위일 가능성이 높습니다. 단위를 확인하세요.`;
    }
    return null;
  }

  function renderInventory(detectedUnit) {
    const inv = S.inventory;
    const skipped = Object.entries(S.doc.stats.skipped);
    const sanity = unitSanityWarning();
    const hiddenLayers = inv.layers.filter(L => L.hidden);
    $('inventory').innerHTML = `
      <p class="muted" style="margin-top:10px">
        단위: ${detectedUnit ? `$INSUNITS=${esc(detectedUnit)} 자동 인식` : '⚠ 도면에 단위 정보 없음 — 위에서 직접 선택하고 아래 치수 검증을 확인하세요'}
        ${skipped.length ? ` · 미해석 엔티티: ${skipped.map(([t, c]) => `${t}×${c}`).join(', ')}` : ''}
      </p>
      ${sanity ? `<p class="warn-box">${esc(sanity)}</p>` : ''}
      ${hiddenLayers.length ? `<p class="warn-box">⚠ 동결/꺼진 레이어 ${hiddenLayers.length}개는 수량 합계에서 제외됩니다: ${esc(hiddenLayers.map(L => L.name).slice(0, 10).join(', '))}${hiddenLayers.length > 10 ? ' 외' : ''}</p>` : ''}
      ${inv.warnings.length ? `<p class="warn-box">${inv.warnings.slice(0, 10).map(esc).join('<br>')}</p>` : ''}
      <div class="table-wrap"><table>
        <tr><th>레이어</th><th>엔티티</th><th>길이합 (도면단위)</th><th>폐합면적합</th><th>경고</th></tr>
        ${inv.layers.map(L => `<tr>
          <td>${esc(L.name)}${L.hidden ? ' <span class="badge v-근거부족">동결/꺼짐</span>' : ''}</td>
          <td>${esc(Object.entries(L.counts).map(([t, c]) => `${t}×${c}`).join(', '))}
              ${L.skipped ? `<span class="muted"> +미해석 ${esc(Object.entries(L.skipped).map(([t, c]) => `${t}×${c}`).join(','))}</span>` : ''}</td>
          <td class="num">${fmt(L.totalLength, 1)}</td>
          <td class="num">${fmt(L.totalArea, 1)}</td>
          <td>${[
            L.approxCount ? `근사${L.approxCount}` : '',
            L.duplicateCount ? `⚠중복${L.duplicateCount}` : '',
            L.invisibleCount ? `불가시${L.invisibleCount}` : '',
          ].filter(Boolean).join(' ')}</td>
        </tr>`).join('')}
      </table></div>
      ${inv.blocks.length ? `<div class="table-wrap"><table>
        <tr><th>블록</th><th>INSERT 수</th><th>레이어별</th></tr>
        ${inv.blocks.map(b => `<tr>
          <td>${esc(b.name)}</td><td class="num">${b.total}</td>
          <td>${esc(Object.entries(b.byLayer).map(([l, c]) => `${l}×${c}`).join(', '))}</td>
        </tr>`).join('')}
      </table></div>` : ''}
      ${inv.dimensions.length ? `<p class="muted">치수(DIMENSION) ${inv.dimensions.length}개 — 실측값 표본: ${inv.dimensions.slice(0, 8).map(d => fmt(d.measurement, 1)).join(', ')}</p>` : ''}`;
  }

  // ── ②-B 도면 only 수량산출 ───────────────────────────────────────

  /** 도면 인벤토리 → 산출표 행 자동 생성 (측정 가능한 레이어 + 블록) */
  function generateTakeoff() {
    const rows = [];
    const layers = S.inventory.layers.slice()
      .sort((a, b) => (b.totalArea - a.totalArea) || (b.totalLength - a.totalLength));
    for (const L of layers) {
      if (L.totalArea <= 0 && L.totalLength <= 0) continue;
      if (L.hidden) continue; // 동결/꺼진 레이어는 산출표에서 제외 (인벤토리에 경고 표시됨)
      // 기본 측정유형: 해치가 있거나 개방 선형이 없는(폐합 위주) 레이어만 면적.
      // 배관 레이어에 심볼용 작은 폐합 루프 하나로 전체가 '면적'이 되던 오도 수정.
      const openLinear = (L.counts.LINE || 0) + (L.counts.ARC || 0);
      const isAreaLayer = !!L.counts.HATCH || (L.closedAreaCount > 0 && openLinear === 0);
      rows.push({
        kind: 'layer', use: false, name: L.name, target: L.name,
        measure: isAreaLayer ? 'area' : 'length',
        // 해치가 있으면 해치만 (경계선과의 이중집계 방지 기본값)
        areaSource: L.counts.HATCH ? 'hatch' : 'both',
        lossPct: 0, value: null, unit: '', detail: '',
      });
    }
    for (const b of S.inventory.blocks) {
      rows.push({
        kind: 'block', use: false, name: b.name, target: b.name,
        measure: 'count', areaSource: 'both', lossPct: 0,
        value: null, unit: '개', detail: '',
      });
    }
    rows.forEach(computeTakeoffRow);
    S.takeoff = rows;
  }

  /** 산출표 한 행 결정적 재계산 */
  function computeTakeoffRow(row) {
    if (!S.doc) return;
    const loss = 1 + (row.lossPct || 0) / 100;
    if (row.kind === 'block') {
      const r = Inventory.measureCount(S.doc, row.target, null);
      row.value = r.value * loss;
      row.unit = '개';
      row.detail = `블록 INSERT ${r.value}개`;
      return;
    }
    if (row.measure === 'length') {
      const r = Inventory.measureLength(S.doc, row.target);
      const f = Inventory.unitFactor(S.drawingUnit, 1);
      row.value = (f != null && r.entityCount) ? r.value * f * loss : null;
      row.unit = 'm';
      row.detail = `선형 ${r.entityCount}개` + (r.approxCount ? `, 근사 ${r.approxCount}` : '');
    } else {
      const r = Inventory.measureArea(S.doc, row.target, row.areaSource);
      const f = Inventory.unitFactor(S.drawingUnit, 2);
      row.value = (f != null && r.entityCount) ? r.value * f * loss : null;
      row.unit = '㎡';
      const srcLabel = { both: '합산', hatch: '해치만', polyline: '폐합선만' }[row.areaSource] || '합산';
      row.detail = `폐합 ${r.entityCount}개(${srcLabel})` + (r.approxCount ? `, 근사 ${r.approxCount}` : '')
        + (r.unsupported ? `, 미지원해치 ${r.unsupported}` : '');
    }
  }

  function takeoffFilterRegex() {
    const raw = ($('tk-filter').value || '').trim();
    if (!raw) return null;
    try { return new RegExp(raw); } catch (e) { return null; }
  }

  function renderTakeoffTable() {
    const re = takeoffFilterRegex();
    const visible = S.takeoff.map((row, i) => ({ row, i }))
      .filter(({ row }) => !re || re.test(row.target));

    $('takeoff-table').innerHTML = `<div class="table-wrap"><table>
      <tr><th>사용</th><th>항목명 (편집 가능)</th><th>유형</th><th>대상</th>
          <th>면적소스</th><th>할증%</th><th>산출수량</th><th>단위</th><th>근거</th></tr>
      ${visible.map(({ row, i }) => `<tr data-tki="${i}">
        <td><input type="checkbox" data-tki="${i}" data-tk="use" ${row.use ? 'checked' : ''}></td>
        <td><input type="text" style="width:200px" value="${esc(row.name)}" data-tki="${i}" data-tk="name"></td>
        <td>${row.kind === 'block' ? '개수' : `<select data-tki="${i}" data-tk="measure">
            <option value="area" ${row.measure === 'area' ? 'selected' : ''}>면적</option>
            <option value="length" ${row.measure === 'length' ? 'selected' : ''}>길이</option>
          </select>`}</td>
        <td class="muted">${row.kind === 'block' ? '🧩 ' : ''}${esc(row.target)}</td>
        <td>${row.kind === 'block' || row.measure === 'length' ? '—' : `<select data-tki="${i}" data-tk="areaSource">
            ${[['hatch', '해치만'], ['polyline', '폐합선만'], ['both', '합산']].map(([v, l]) =>
              `<option value="${v}" ${row.areaSource === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>`}</td>
        <td><input type="number" style="width:60px" step="0.1" value="${row.lossPct}" data-tki="${i}" data-tk="lossPct"></td>
        <td class="num" id="tk-val-${i}">${fmt(row.value, 3)}</td>
        <td>${esc(row.unit)}</td>
        <td class="muted" id="tk-det-${i}">${esc(row.detail)}</td>
      </tr>`).join('')}
    </table></div>`;

    const wrap = $('takeoff-table');
    wrap.querySelectorAll('[data-tk]').forEach(el => {
      const i = parseInt(el.getAttribute('data-tki'), 10);
      const k = el.getAttribute('data-tk');
      const row = S.takeoff[i];
      const ev = (k === 'name') ? 'input' : 'change';
      el.addEventListener(ev, () => {
        if (k === 'use') { row.use = el.checked; updateTakeoffStatus(); return; }
        if (k === 'name') { row.name = el.value; return; }
        if (k === 'lossPct') row.lossPct = parseFloat(el.value) || 0;
        else row[k] = el.value;
        computeTakeoffRow(row);
        $(`tk-val-${i}`).textContent = fmt(row.value, 3);
        $(`tk-det-${i}`).textContent = row.detail;
      });
    });
    wrap.querySelectorAll('tr[data-tki]').forEach(tr => {
      tr.addEventListener('mouseenter', () => {
        const row = S.takeoff[parseInt(tr.getAttribute('data-tki'), 10)];
        if (!S.renderer) return;
        S.renderer.highlight(row.kind === 'layer' ? [row.target] : [], row.kind === 'block' ? [row.target] : []);
      });
      tr.addEventListener('mouseleave', () => S.renderer && S.renderer.highlight([], []));
    });
    updateTakeoffStatus();
  }

  function updateTakeoffStatus() {
    $('st-takeoff').textContent =
      `${S.takeoff.filter(r => r.use).length}개 선택 / ${S.takeoff.length}개 항목`;
  }

  function takeoffExportRows() {
    const checked = S.takeoff.filter(r => r.use && r.value != null);
    if (checked.length) return checked;
    const re = takeoffFilterRegex();
    return S.takeoff.filter(r => r.value != null && (!re || re.test(r.target)));
  }

  function downloadCsv(text, filename) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  const csvEsc = s => {
    const t = s == null ? '' : String(s);
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };

  $('tk-filter').addEventListener('input', renderTakeoffTable);
  $('tk-all').addEventListener('click', () => {
    const re = takeoffFilterRegex();
    S.takeoff.forEach(r => { if (!re || re.test(r.target)) r.use = true; });
    renderTakeoffTable();
  });
  $('tk-none').addEventListener('click', () => {
    S.takeoff.forEach(r => { r.use = false; });
    renderTakeoffTable();
  });

  // 수량산출 초안 CSV (검토·감리용)
  $('tk-csv').addEventListener('click', () => {
    const rows = takeoffExportRows();
    if (!rows.length) { alert('내보낼 행이 없습니다.'); return; }
    const out = [['항목명', '유형', '대상(레이어/블록)', '면적소스', '할증%', '산출수량', '단위', '산출근거', '도면단위']];
    for (const r of rows) {
      out.push([r.name, { area: '면적', length: '길이', count: '개수' }[r.measure], r.target,
        r.measure === 'area' ? ({ both: '합산', hatch: '해치만', polyline: '폐합선만' }[r.areaSource]) : '',
        r.lossPct || 0, Number(r.value.toFixed(3)), r.unit, r.detail, S.drawingUnit]);
    }
    downloadCsv('﻿' + out.map(row => row.map(csvEsc).join(',')).join('\r\n'),
      `수량산출초안_${new Date().toISOString().slice(0, 10)}.csv`);
  });

  // 내역서 양식 CSV — 규격·단가 채워 xlsx 저장하면 ①단계로 재업로드 가능
  $('tk-boq').addEventListener('click', () => {
    const rows = takeoffExportRows();
    if (!rows.length) { alert('내보낼 행이 없습니다.'); return; }
    const out = [['공종', '품명', '규격', '단위', '당초수량', '변경수량', '재료비', '노무비', '경비', '합계단가', '금액', '비고']];
    for (const r of rows) {
      out.push(['', r.name, '', r.unit, '', Number(r.value.toFixed(3)), '', '', '', '', '',
        `도면산출: ${r.target} / ${r.detail}`]);
    }
    downloadCsv('﻿' + out.map(row => row.map(csvEsc).join(',')).join('\r\n'),
      `내역서양식_${new Date().toISOString().slice(0, 10)}.csv`);
  });

  // ── ③ 매핑 승인 ──────────────────────────────────────────────────

  function initMappings() {
    S.mappings = Mapping.heuristicSuggest(S.items, S.inventory);
    renderMappingTable();
  }

  $('btn-ai-suggest').addEventListener('click', async () => {
    if (!CosteyemoConfig.get().GEMINI_API_KEY) {
      alert('설정(⚙)에서 Gemini API 키를 먼저 입력하세요.');
      return;
    }
    // 외부 전송 옵트인 (DESIGN §8-6): 무엇이 나가는지 명시하고 동의받는다
    const consent = confirm(
      'AI 매핑 제안을 위해 다음 데이터가 Google Gemini API로 전송됩니다:\n\n' +
      '- 내역 항목명·규격·단위\n- 도면 레이어명·블록명·엔티티 통계\n- 도면 문자(TEXT) 표본 최대 40건 (공사명 등이 포함될 수 있음)\n\n' +
      '도면 벡터(형상 좌표) 자체는 전송되지 않습니다. 계속하시겠습니까?');
    if (!consent) return;
    $('btn-ai-suggest').disabled = true;
    $('st3').textContent = 'AI 제안 요청 중…';
    try {
      S.mappings = await Mapping.suggest(S.items, S.inventory);
      renderMappingTable();
      $('st3').textContent = 'AI 제안 반영 — 확인 후 확정하세요';
    } catch (e) {
      alert('AI 제안 실패: ' + e.message);
      $('st3').textContent = '';
    } finally {
      $('btn-ai-suggest').disabled = false;
    }
  });

  function renderMappingTable() {
    const layerOpts = sel => ['<option value="">(선택)</option>']
      .concat(S.inventory.layers.map(L =>
        `<option value="${esc(L.name)}" ${sel === L.name ? 'selected' : ''}>${esc(L.name)}</option>`)).join('');
    const blockOpts = sel => ['<option value="">(선택)</option>']
      .concat(S.inventory.blocks.map(b =>
        `<option value="${esc(b.name)}" ${sel === b.name ? 'selected' : ''}>${esc(b.name)} (${b.total})</option>`)).join('');
    const byId = {};
    S.items.forEach(i => { byId[i.id] = i; });

    $('mapping-table').innerHTML = `<div class="table-wrap"><table>
      <tr><th>품명 / 규격</th><th>단위</th><th>측정</th><th>레이어</th><th>블록(개수용)</th>
          <th>면적소스</th><th>할증%</th><th>제안 근거</th><th>도면수량</th><th>확정</th></tr>
      ${S.mappings.map((m, idx) => {
        const item = byId[m.itemId];
        const q = S.quantities[m.itemId];
        return `<tr data-idx="${idx}">
          <td>${esc(item.name)}<br><span class="muted">${esc(item.spec)}</span></td>
          <td>${esc(item.unit)}</td>
          <td><select data-idx="${idx}" data-k="measure">
            ${['length', 'area', 'count', 'none'].map(v =>
              `<option value="${v}" ${m.measure === v ? 'selected' : ''}>${{ length: '길이', area: '면적', count: '개수', none: '측정 안함' }[v]}</option>`).join('')}
          </select></td>
          <td><select data-idx="${idx}" data-k="layer">${layerOpts(m.layer)}</select></td>
          <td><select data-idx="${idx}" data-k="block">${blockOpts(m.block)}</select></td>
          <td><select data-idx="${idx}" data-k="areaSource" title="해치 위에 경계선이 겹친 도면은 이중집계 방지를 위해 소스를 지정">
            ${[['both', '합산'], ['hatch', '해치만'], ['polyline', '폐합선만']].map(([v, l]) =>
              `<option value="${v}" ${(m.areaSource || 'both') === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></td>
          <td><input type="number" style="width:64px" step="0.1" value="${m.lossPct}" data-idx="${idx}" data-k="lossPct"></td>
          <td class="muted">${m.suggestedBy ? `[${m.suggestedBy === 'ai' ? 'AI' : '휴리스틱'}] ${esc(m.reason)}` : ''}</td>
          <td class="num">${q ? fmt(q.value, 3) + ' ' + esc(item.unitCode) : '—'}</td>
          <td><input type="checkbox" data-idx="${idx}" data-k="confirmed" ${m.confirmed ? 'checked' : ''}></td>
        </tr>`;
      }).join('')}
    </table></div>`;

    const wrap = $('mapping-table');
    wrap.querySelectorAll('select[data-k], input[data-k]').forEach(el => {
      el.addEventListener('change', () => {
        const m = S.mappings[parseInt(el.getAttribute('data-idx'), 10)];
        const k = el.getAttribute('data-k');
        if (k === 'confirmed') m.confirmed = el.checked;
        else if (k === 'lossPct') m.lossPct = parseFloat(el.value) || 0;
        else {
          m[k] = el.value || null;
          if (k === 'layer' || k === 'block') { m.suggestedBy = 'user'; m.reason = '사용자 지정'; }
        }
      });
    });
    // 행 hover → 도면 하이라이트
    wrap.querySelectorAll('tr[data-idx]').forEach(tr => {
      tr.addEventListener('mouseenter', () => {
        const m = S.mappings[parseInt(tr.getAttribute('data-idx'), 10)];
        if (!S.renderer) return;
        S.renderer.highlight(m.layer ? [m.layer] : [], m.block ? [m.block] : []);
      });
      tr.addEventListener('mouseleave', () => S.renderer && S.renderer.highlight([], []));
    });
  }

  $('btn-measure').addEventListener('click', () => {
    const confirmed = S.mappings.filter(m => m.confirmed && m.measure !== 'none');
    if (!confirmed.length) {
      alert('확정된 매핑이 없습니다. 측정할 행의 [확정]을 체크하세요.');
      return;
    }
    S.quantities = Mapping.measure(S.doc, S.items, S.mappings, S.drawingUnit);
    renderMappingTable();
    const n = Object.keys(S.quantities).length;
    $('st3').textContent = `${n}개 항목 측정 완료 (도면단위 ${S.drawingUnit} → 내역단위 환산)`;
    unlock('step5', true);
  });

  // ── ④ 기준단가 ───────────────────────────────────────────────────

  $('file-refcsv').addEventListener('change', async ev => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      S.refRecords = RefPrice.loadCsv(await f.text());
      let matched = 0;
      for (const item of S.items) {
        const rec = RefPrice.match(item, S.refRecords);
        if (rec) {
          const priceEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="price"]`);
          const srcEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="source"]`);
          if (priceEl) { priceEl.value = rec.price; srcEl.value = rec.source; matched++; }
        }
      }
      $('st4').textContent = `CSV ${S.refRecords.length}건 로드, ${matched}건 자동 매칭 (품명+규격 완전일치만)`;
    } catch (e) {
      alert('CSV 읽기 실패: ' + e.message);
    }
  });

  function renderRefTable() {
    $('ref-table').innerHTML = `<div class="table-wrap"><table>
      <tr><th>품명</th><th>규격</th><th>단위</th><th>제출단가</th><th>기준단가 (원)</th><th>출처</th><th>품셈</th></tr>
      ${S.items.map(i => `<tr>
        <td>${esc(i.name)}</td><td>${esc(i.spec)}</td><td>${esc(i.unit)}</td>
        <td class="num">${fmt(i.unitPrice.total, 0)}</td>
        <td><input type="number" style="width:110px" data-item="${i.id}" data-k="price" placeholder="미입력=근거부족"></td>
        <td><input type="text" style="width:180px" data-item="${i.id}" data-k="source" placeholder="예: 물가정보 2026-06 p.312"></td>
        <td><button class="btn" data-pumsem="${i.id}" title="표준품셈 일위대가 재구성">📖</button></td>
      </tr>`).join('')}
    </table></div>`;

    $('ref-table').querySelectorAll('button[data-pumsem]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = S.items.find(i => i.id === btn.getAttribute('data-pumsem'));
        if (!item || !window.PumsemModal) return;
        PumsemModal.open(item, (price, source) => {
          const priceEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="price"]`);
          const srcEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="source"]`);
          if (priceEl) priceEl.value = price;
          if (srcEl) srcEl.value = source;
        });
      });
    });
  }

  /** 기준단가·출처를 입력칸에 반영 (세션 복원용) */
  function applyRefPrices(map) {
    for (const item of S.items) {
      const rec = map[item.id];
      if (!rec) continue;
      const priceEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="price"]`);
      const srcEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="source"]`);
      if (priceEl && rec.price != null) priceEl.value = rec.price;
      if (srcEl && rec.source) srcEl.value = rec.source;
    }
  }

  function collectRefPrices() {
    const out = {};
    for (const item of S.items) {
      const priceEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="price"]`);
      const srcEl = document.querySelector(`#ref-table input[data-item="${item.id}"][data-k="source"]`);
      const price = priceEl && priceEl.value !== '' ? parseFloat(priceEl.value) : null;
      if (price != null && price > 0) {
        out[item.id] = { price, source: (srcEl && srcEl.value.trim()) || '수동입력' };
      }
    }
    return out;
  }

  // ── ⑤ 판정표 ─────────────────────────────────────────────────────

  /** 밴드 무결성 방어 — 역전/0 상태로 판정하지 않는다 */
  function sanitizedBands() {
    const c = CosteyemoConfig.get();
    let ok = c.BAND_OK, warn = c.BAND_WARN;
    if (!(ok > 0 && warn > ok)) {
      alert(`판정 밴드 설정이 올바르지 않아(적정 ${ok}%/검토요망 ${warn}%) 기본값 5/15로 판정합니다. ⚙ 설정을 확인하세요.`);
      ok = 5; warn = 15;
    }
    return { ok, warn };
  }

  $('btn-verdict').addEventListener('click', () => {
    const bands = sanitizedBands();
    const refPrices = collectRefPrices();
    S.verdicts = Verdict.computeVerdicts(S.items, S.quantities, refPrices, bands);
    S.lastBands = bands;
    renderVerdicts(bands);
    $('btn-csv').style.display = '';
  });

  function renderVerdicts(bands) {
    const sum = Verdict.summarize(S.verdicts);
    const order = ['적정', '검토요망', '과다', '과소', '근거부족'];
    $('verdict-summary').innerHTML = `
      <div class="cards">
        ${order.map(v => `<div class="card"><div class="k">${v}</div><div class="v">${sum.byVerdict[v] || 0}</div></div>`).join('')}
        <div class="card"><div class="k">과다방향 (+)</div>
          <div class="v">${sum.impactPlus == null ? '—' : '+' + fmt(sum.impactPlus, 0) + '원'}</div></div>
        <div class="card"><div class="k">과소방향 (−)</div>
          <div class="v">${sum.impactMinus == null ? '—' : fmt(sum.impactMinus, 0) + '원'}</div></div>
        <div class="card"><div class="k">순영향 (${sum.impactCount}건)</div>
          <div class="v">${sum.amountImpact == null ? '—' : (sum.amountImpact >= 0 ? '+' : '') + fmt(sum.amountImpact, 0) + '원'}</div></div>
      </div>
      <p class="muted">밴드: |편차| ≤ ${bands.ok}% 적정 / ≤ ${bands.warn}% 검토요망 / 초과 과다·과소 · 기준값 없는 축은 판정하지 않고 근거부족 처리
        · 순영향은 과다·과소가 상쇄된 값이므로 방향별 카드를 함께 볼 것</p>`;

    const byId = {};
    S.items.forEach(i => { byId[i.id] = i; });
    const badge = v => `<span class="badge v-${v}">${v}</span>`;
    $('verdict-table').innerHTML = `<div class="table-wrap"><table>
      <tr><th>품명 / 규격</th><th>단위</th>
          <th>당초</th><th>변경</th><th>증감</th><th>도면수량</th><th>수량편차</th><th>수량판정</th>
          <th>제출단가</th><th>기준단가</th><th>단가편차</th><th>단가판정</th>
          <th>종합</th><th>금액영향</th><th>근거</th></tr>
      ${S.verdicts.map(v => {
        const i = byId[v.itemId];
        return `<tr data-vitem="${esc(v.itemId)}">
          <td>${esc(i.name)}<br><span class="muted">${esc(i.spec)}</span></td>
          <td>${esc(i.unit)}</td>
          <td class="num">${fmt(v.qty.before, 3)}</td>
          <td class="num">${fmt(v.qty.submitted, 3)}</td>
          <td class="num">${v.qty.delta == null ? '—' : (v.qty.delta > 0 ? '+' : '') + fmt(v.qty.delta, 3)}</td>
          <td class="num">${fmt(v.qty.basis, 3)}</td>
          <td class="num">${v.qty.devPct == null ? '—' : fmt(v.qty.devPct, 1) + '%'}</td>
          <td>${badge(v.qty.verdict)}</td>
          <td class="num">${fmt(v.price.submitted, 0)}${v.partialPrice ? ' <span class="badge v-검토요망">부분합</span>' : ''}</td>
          <td class="num">${fmt(v.price.basis, 0)}</td>
          <td class="num">${v.price.devPct == null ? '—' : fmt(v.price.devPct, 1) + '%'}</td>
          <td>${badge(v.price.verdict)}</td>
          <td>${badge(v.overall)}${v.checkFailed ? ' ⚠검산' : ''}</td>
          <td class="num">${v.amountImpact == null ? '—' : fmt(v.amountImpact, 0)}</td>
          <td class="muted">${esc([v.qty.detail, v.price.source].filter(Boolean).join(' · '))}</td>
        </tr>`;
      }).join('')}
    </table></div>`;

    // 근거 추적: 판정 행 hover → 매핑된 레이어/블록을 도면에서 하이라이트
    $('verdict-table').querySelectorAll('tr[data-vitem]').forEach(tr => {
      tr.addEventListener('mouseenter', () => {
        if (!S.renderer) return;
        const m = S.mappings.find(x => x.itemId === tr.getAttribute('data-vitem'));
        if (m) S.renderer.highlight(m.layer ? [m.layer] : [], m.block ? [m.block] : []);
      });
      tr.addEventListener('mouseleave', () => S.renderer && S.renderer.highlight([], []));
    });
    $('st5').textContent = `${sum.total}개 항목 판정 완료`;
  }

  $('btn-csv').addEventListener('click', () => {
    // 감사 추적 메타 (DESIGN §8-5): 어떤 기준·입력으로 나온 판정인지 CSV에 동봉
    const meta = {
      bands: S.lastBands || sanitizedBands(),
      laborPeriod: (window.LABOR_RATES && LABOR_RATES.meta.period)
        ? `${LABOR_RATES.meta.period}${LABOR_RATES.meta.verified ? '' : ' (미검증)'}` : null,
      pumsemSource: (window.PUMSEM_DB && PUMSEM_DB.meta)
        ? `${PUMSEM_DB.meta.source} — ${PUMSEM_DB.meta.note}` : null,
      drawingUnit: S.doc ? S.drawingUnit : null,
      files: S.fileMeta || {},
    };
    const csv = Verdict.toCsv(S.items, S.verdicts, meta);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `costeyemo_판정표_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // ── 세션 복원 (Drive 검토이력에서 로드) ──────────────────────────

  /**
   * @param data   저장된 세션 JSON (drive_sync.js가 만든 형식)
   * @param dxfBuf 도면 ArrayBuffer (Drive에서 재다운로드, 없으면 도면 단계 생략)
   */
  async function restoreSession(data, dxfBuf) {
    S.items = data.items || [];
    renderItemsTable();
    renderRefTable();
    $('st1').textContent = `${S.items.length}개 항목 (이력 복원)`;
    unlock('step4', S.items.length > 0);

    if (dxfBuf) await loadDxf(dxfBuf);
    if (data.drawingUnit) { S.drawingUnit = data.drawingUnit; $('unit-select').value = data.drawingUnit; }

    // 도면 only 산출표 복원 (저장본의 편집 내용 우선, 값은 재계산)
    if (S.doc && data.takeoff && data.takeoff.length) {
      S.takeoff = data.takeoff;
      S.takeoff.forEach(computeTakeoffRow);
      renderTakeoffTable();
    }

    S.quantities = data.quantities || {};
    S.mappings = (data.mappings || []).length ? data.mappings : S.mappings;
    if (S.doc && S.items.length) {
      unlock('step3', true);
      if (!S.mappings.length) initMappings();
      else renderMappingTable();
    }
    applyRefPrices(data.refPrices || {});

    if (data.verdicts && data.verdicts.length) {
      S.verdicts = data.verdicts;
      const c = CosteyemoConfig.get();
      renderVerdicts(data.bands || { ok: c.BAND_OK, warn: c.BAND_WARN });
      unlock('step5', true);
      $('btn-csv').style.display = '';
    }
  }

  // ── 공통 ─────────────────────────────────────────────────────────
  $('btn-config').addEventListener('click', () => CosteyemoConfig.open());
  $('btn-manual').addEventListener('click', () => window.Manual && Manual.open());

  // 반응형: 창 크기·기기 회전 시 도면 캔버스 재맞춤
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (!S.renderer) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const canvas = $('dxf-canvas');
      canvas.width = canvas.clientWidth;
      canvas.height = canvas.clientHeight || 460;
      S.renderer.fit();
    }, 150);
  });

  window.CosteyemoApp = {
    state: S,
    loadDxf,
    restoreSession,
    collectRefPrices,
    onConfigChange() { /* 밴드 변경 등은 다음 판정 실행 시 반영 */ },
  };
})();
