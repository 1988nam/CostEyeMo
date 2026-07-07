/**
 * CostEyeMo — 도면 인벤토리 & 결정적 수량 측정
 *
 * parse된 doc에서 레이어별 통계(인벤토리)를 만들고,
 * 매핑 확정 후 길이/면적/개수를 닫힌 형식으로 산출한다.
 *
 * 적대적 리뷰(2026-07-07) 반영 원칙: "부분 성공을 정상 성공처럼 보고하지 않는다"
 *  - 동결/꺼진 레이어·불가시 엔티티는 측정에서 제외하고 그 사실을 결과에 남긴다
 *  - 미해석(SPLINE 등)·중복 엔티티·자기교차는 측정 결과에 경고로 첨부한다
 *  - HATCH 다중 경로는 중첩 깊이(짝홀) 규칙으로 처리 (분리 영역은 합산, 구멍은 차감)
 */
(function (root) {
  'use strict';

  const G = (typeof module !== 'undefined' && module.exports)
    ? require('./geometry.js')
    : root.Geometry;

  const LINEAR_TYPES = ['LINE', 'ARC', 'LWPOLYLINE', 'POLYLINE'];

  /** 동결(frozen)·꺼짐(off) 레이어 집합 — 화면에 안 보이는 도형은 수량에 넣지 않는다 */
  function hiddenLayerSet(doc) {
    const s = new Set();
    for (const L of doc.layers) if (L.frozen || L.off) s.add(L.name);
    return s;
  }

  /** 측정 공통 제외 판정 */
  function excluded(e, hidden) {
    return e.paperSpace || e.invisible || hidden.has(e.layer);
  }

  function entityLength(e) {
    switch (e.type) {
      case 'LINE': // z 성분 포함 3D 길이 — 입상관(라이저)이 0으로 죽는 결함 수정
        return Math.hypot(e.x2 - e.x1, e.y2 - e.y1, (e.z2 || 0) - (e.z1 || 0));
      case 'ARC': return G.arcLength(e.r, e.startAngle, e.endAngle);
      case 'LWPOLYLINE':
      case 'POLYLINE': return G.polylineLength(e.vertices, e.closed);
      default: return 0;
    }
  }

  /** HATCH 경로 → 평면 다각형 (중첩 판정·면적용) */
  function hatchPathPoly(path) {
    if (path.polyline) {
      if (path.vertices.length < 2) return null;
      const pts = [];
      const n = path.vertices.length;
      for (let i = 0; i < n; i++) {
        const p1 = path.vertices[i], p2 = path.vertices[(i + 1) % n];
        if (p1.bulge) {
          const seg = G.sampleBulge(p1, p2, p1.bulge, 8);
          for (let k = 0; k < seg.length - 1; k++) pts.push(seg[k]);
        } else {
          pts.push({ x: p1.x, y: p1.y });
        }
      }
      return { pts, area: G.polylineArea(path.vertices) };
    }
    // edge path: line/arc 에지를 꼭짓점 열로 전개
    const pts = [];
    for (const ed of path.edges) {
      if (ed.kind === 'line') {
        pts.push({ x: ed.x1, y: ed.y1 });
      } else if (ed.kind === 'arc') {
        const sampled = G.sampleArc(ed.cx, ed.cy, ed.r, ed.startAngle, ed.endAngle, 2);
        const arcPts = ed.ccw ? sampled : sampled.slice().reverse();
        for (let k = 0; k < arcPts.length - 1; k++) pts.push(arcPts[k]);
      }
    }
    if (pts.length < 3) return null;
    let sh = 0;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k], q = pts[(k + 1) % pts.length];
      sh += p.x * q.y - q.x * p.y;
    }
    return { pts, area: Math.abs(sh / 2) };
  }

  /**
   * HATCH 면적 — 중첩 깊이(짝홀) 규칙.
   * 분리된 영역 여러 개 = 합산, 다른 경로 안의 경로 = 구멍(차감), 구멍 속 섬 = 재합산.
   * (기존 "최대 경로 − 나머지" 가정은 분리 영역 2개에서 면적 0을 만드는 결함이었음)
   */
  function hatchArea(e) {
    const polys = [];
    for (const path of e.paths) {
      if (path.approx) return { area: null, approx: true };
      const poly = hatchPathPoly(path);
      if (!poly) return { area: null, approx: true };
      polys.push(poly);
    }
    if (!polys.length) return { area: null, approx: true };
    let total = 0;
    for (let i = 0; i < polys.length; i++) {
      let depth = 0;
      const rep = polys[i].pts[0];
      for (let j = 0; j < polys.length; j++) {
        if (i === j) continue;
        if (polys[j].area > polys[i].area && G.pointInPolygon(rep, polys[j].pts)) depth++;
      }
      total += (depth % 2 === 0 ? 1 : -1) * polys[i].area;
    }
    return { area: Math.max(0, total), approx: !!e.approx };
  }

  function entityArea(e) {
    switch (e.type) {
      case 'CIRCLE': return { area: Math.PI * e.r * e.r, approx: false };
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        if (!e.closed) return { area: null, approx: false };
        // 자기교차 폐합선: 신발끈 면적이 상쇄되어 조용히 작아짐 → 근사 표기
        const si = G.selfIntersects(e.vertices);
        return { area: G.polylineArea(e.vertices), approx: !!e.approx || si === true || si === null };
      }
      case 'HATCH': return hatchArea(e);
      default: return { area: null, approx: false };
    }
  }

  /** 완전중복 엔티티 검출 키 (동일좌표 복사본 이중집계 경고용) */
  function dupKey(e) {
    const r = v => Math.round(v * 1e6) / 1e6;
    switch (e.type) {
      case 'LINE': {
        const a = [r(e.x1), r(e.y1)], b = [r(e.x2), r(e.y2)];
        const [p, q] = (a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])) ? [a, b] : [b, a];
        return `L|${p}|${q}`;
      }
      case 'ARC': return `A|${r(e.cx)},${r(e.cy)},${r(e.r)},${r(e.startAngle)},${r(e.endAngle)}`;
      case 'CIRCLE': return `C|${r(e.cx)},${r(e.cy)},${r(e.r)}`;
      case 'INSERT': return `I|${e.name}|${r(e.x)},${r(e.y)},${r(e.rotation)}`;
      case 'LWPOLYLINE':
      case 'POLYLINE':
        return `P|${e.closed ? 1 : 0}|` + e.vertices.map(v => `${r(v.x)},${r(v.y)},${r(v.bulge || 0)}`).join(';');
      default: return null;
    }
  }

  /** 레이어별 통계 — 매핑 후보 제안과 UI 표시용 */
  function buildInventory(doc) {
    const hidden = hiddenLayerSet(doc);
    const layerMeta = {};
    for (const L of doc.layers) layerMeta[L.name] = L;

    const layers = {};
    const blocks = {}; // name → {total, byLayer}
    const texts = [];
    const dimensions = [];

    const layerOf = name => {
      if (!layers[name]) {
        const meta = layerMeta[name];
        layers[name] = {
          name,
          hidden: hidden.has(name),
          frozen: !!(meta && meta.frozen),
          off: !!(meta && meta.off),
          counts: {},
          totalLength: 0,
          closedAreaCount: 0,
          totalArea: 0,
          approxCount: 0,
          invisibleCount: 0,
          duplicateCount: 0,
          skipped: (doc.stats.skippedByLayer && doc.stats.skippedByLayer[name]) || null,
        };
      }
      return layers[name];
    };

    const dupSeen = new Set();
    for (const e of doc.entities) {
      if (e.paperSpace) continue; // 도곽·표제란 제외
      const L = layerOf(e.layer);
      L.counts[e.type] = (L.counts[e.type] || 0) + 1;
      if (e.approx) L.approxCount++;
      if (e.invisible) { L.invisibleCount++; continue; } // 통계엔 세되 수량엔 미포함

      const k = dupKey(e);
      if (k) {
        const full = e.layer + '§' + k;
        if (dupSeen.has(full)) L.duplicateCount++;
        else dupSeen.add(full);
      }

      // 동결/꺼진 레이어는 통계(표시)만 하고 수량 합계는 쌓지 않는다
      if (!L.hidden) {
        if (LINEAR_TYPES.includes(e.type)) L.totalLength += entityLength(e);
        const a = entityArea(e);
        if (a.area !== null) { L.closedAreaCount++; L.totalArea += a.area; }
      }

      if (e.type === 'INSERT') {
        const b = blocks[e.name] || (blocks[e.name] = { name: e.name, total: 0, byLayer: {} });
        const n = (e.cols || 1) * (e.rows || 1); // 배열 삽입 반영
        b.total += n;
        b.byLayer[e.layer] = (b.byLayer[e.layer] || 0) + n;
      }
      if (e.type === 'TEXT' || e.type === 'MTEXT') {
        if (e.text && e.text.trim()) texts.push({ layer: e.layer, text: e.text.trim(), x: e.x, y: e.y });
      }
      if (e.type === 'DIMENSION') dimensions.push({ layer: e.layer, measurement: e.measurement, override: e.textOverride });
    }

    return {
      layers: Object.values(layers).sort((a, b) => a.name.localeCompare(b.name)),
      blocks: Object.values(blocks).sort((a, b) => b.total - a.total),
      texts,
      dimensions,
      warnings: doc.warnings,
    };
  }

  // ── 매핑 확정 후 측정 (결정적) ──────────────────────────────────

  /** 측정 결과 공통 경고 필드 초기화 */
  function baseResult(doc, layer) {
    const hidden = hiddenLayerSet(doc);
    return {
      value: 0, entityCount: 0, approxCount: 0, handles: [],
      duplicateCount: 0,
      invisibleSkipped: 0,
      hiddenLayer: hidden.has(layer), // 대상 레이어 자체가 동결/꺼짐 — 사람이 확인해야 함
      skippedTypes: (doc.stats.skippedByLayer && doc.stats.skippedByLayer[layer]) || null,
      _hidden: hidden,
    };
  }

  /** 레이어의 선형 길이 합. */
  function measureLength(doc, layer) {
    const out = baseResult(doc, layer);
    const seen = new Set();
    for (const e of doc.entities) {
      if (e.paperSpace || e.layer !== layer || !LINEAR_TYPES.includes(e.type)) continue;
      if (e.invisible) { out.invisibleSkipped++; continue; }
      const k = dupKey(e);
      if (k) { if (seen.has(k)) out.duplicateCount++; else seen.add(k); }
      out.value += entityLength(e);
      out.entityCount++;
      if (e.approx) out.approxCount++;
      if (e.handle) out.handles.push(e.handle);
    }
    delete out._hidden;
    return out;
  }

  /**
   * 레이어의 닫힌 면적 합.
   * @param source 'both'(기본) | 'hatch'(해치만) | 'polyline'(폐합 폴리라인·원만)
   */
  function measureArea(doc, layer, source) {
    const src = source || 'both';
    const out = baseResult(doc, layer);
    out.unsupported = 0;
    const seen = new Set();
    for (const e of doc.entities) {
      if (e.paperSpace || e.layer !== layer) continue;
      if (src === 'hatch' && e.type !== 'HATCH') continue;
      if (src === 'polyline' && e.type === 'HATCH') continue;
      if (e.invisible) { out.invisibleSkipped++; continue; }
      const a = entityArea(e);
      if (a.area === null) {
        if (e.type === 'HATCH') out.unsupported++;
        continue;
      }
      const k = dupKey(e);
      if (k) { if (seen.has(k)) out.duplicateCount++; else seen.add(k); }
      out.value += a.area;
      out.entityCount++;
      if (a.approx) out.approxCount++;
      if (e.handle) out.handles.push(e.handle);
    }
    delete out._hidden;
    return out;
  }

  /** 블록 INSERT 개수 (배열 삽입 cols×rows 반영, layer 지정 시 해당 레이어만). */
  function measureCount(doc, blockName, layer) {
    const out = baseResult(doc, layer || '');
    if (!layer) out.hiddenLayer = false;
    const hidden = out._hidden;
    const seen = new Set();
    for (const e of doc.entities) {
      if (e.paperSpace || e.type !== 'INSERT' || e.name !== blockName) continue;
      if (layer && e.layer !== layer) continue;
      if (e.invisible) { out.invisibleSkipped++; continue; }
      if (!layer && hidden.has(e.layer)) { out.invisibleSkipped++; continue; } // 동결 레이어 위 블록
      const k = dupKey(e);
      if (k) { if (seen.has(k)) out.duplicateCount++; else seen.add(k); }
      out.value += (e.cols || 1) * (e.rows || 1);
      out.entityCount++;
      if (e.handle) out.handles.push(e.handle);
    }
    delete out._hidden;
    return out;
  }

  /** 측정 결과의 경고를 사람이 읽을 문구로 (매핑 detail·산출근거에 첨부) */
  function resultWarnings(r) {
    const w = [];
    if (r.hiddenLayer) w.push('⚠대상 레이어가 동결/꺼짐 상태');
    if (r.duplicateCount) w.push(`⚠동일좌표 중복 ${r.duplicateCount}건 포함(이중집계 의심)`);
    if (r.invisibleSkipped) w.push(`불가시 ${r.invisibleSkipped}건 제외`);
    if (r.approxCount) w.push(`근사 ${r.approxCount}건`);
    if (r.unsupported) w.push(`미지원 해치 ${r.unsupported}건 제외`);
    if (r.skippedTypes) {
      w.push('⚠미해석 제외: ' + Object.entries(r.skippedTypes).map(([t, c]) => `${t}×${c}`).join(','));
    }
    return w;
  }

  /** 도면단위 → 내역단위 환산 계수. lengthPower: 길이 1, 면적 2 */
  const TO_METER = { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048 };
  function unitFactor(drawingUnit, lengthPower) {
    const f = TO_METER[drawingUnit];
    if (!f) return null;
    return Math.pow(f, lengthPower);
  }

  const Inventory = {
    buildInventory, measureLength, measureArea, measureCount,
    entityLength, entityArea, unitFactor, resultWarnings, hiddenLayerSet,
  };
  root.Inventory = Inventory;
  if (typeof module !== 'undefined' && module.exports) module.exports = Inventory;
})(typeof globalThis !== 'undefined' ? globalThis : this);
