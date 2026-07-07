/**
 * CostEyeMo — 도면 미리보기 캔버스 (팬/줌 + 레이어 하이라이트)
 * 렌더링 전용 근사 샘플링 사용 — 수량 계산에는 관여하지 않는다.
 */
(function (root) {
  'use strict';

  const G = root.Geometry;

  const PALETTE = ['#7aa2f7', '#9ece6a', '#e0af68', '#bb9af7', '#7dcfff', '#f7768e', '#73daca', '#ff9e64'];
  const DIM_COLOR = 'rgba(120,130,150,0.35)';
  const HILITE = '#ffd166';

  function entityPolylines(e) {
    // 엔티티 → 월드좌표 선분열 배열
    switch (e.type) {
      case 'LINE':
        return [[{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }]];
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const pts = [];
        const n = e.vertices.length;
        if (!n) return [];
        const last = e.closed ? n : n - 1;
        for (let i = 0; i < last; i++) {
          const p1 = e.vertices[i], p2 = e.vertices[(i + 1) % n];
          const seg = (p1.bulge ? G.sampleBulge(p1, p2, p1.bulge, 8) : [p1, p2]);
          for (let k = (i === 0 ? 0 : 1); k < seg.length; k++) pts.push(seg[k]);
        }
        return [pts];
      }
      case 'ARC':
        return [G.sampleArc(e.cx, e.cy, e.r, e.startAngle, e.endAngle, 8)];
      case 'CIRCLE':
        return [G.sampleArc(e.cx, e.cy, e.r, 0, 360, 10)];
      case 'HATCH': {
        const out = [];
        for (const path of e.paths || []) {
          if (path.polyline && path.vertices.length) {
            const pts = [];
            const n = path.vertices.length;
            for (let i = 0; i < n; i++) {
              const p1 = path.vertices[i], p2 = path.vertices[(i + 1) % n];
              const seg = (p1.bulge ? G.sampleBulge(p1, p2, p1.bulge, 8) : [p1, p2]);
              for (let k = (i === 0 ? 0 : 1); k < seg.length; k++) pts.push(seg[k]);
            }
            out.push(pts);
          } else if (path.edges) {
            for (const ed of path.edges) {
              if (ed.kind === 'line') out.push([{ x: ed.x1, y: ed.y1 }, { x: ed.x2, y: ed.y2 }]);
              else if (ed.kind === 'arc') out.push(G.sampleArc(ed.cx, ed.cy, ed.r, ed.startAngle, ed.endAngle, 8));
            }
          }
        }
        return out;
      }
      default:
        return [];
    }
  }

  function create(canvas, doc) {
    const ctx = canvas.getContext('2d');
    const layerColor = {};
    doc.layers.forEach((L, i) => { layerColor[L.name] = PALETTE[i % PALETTE.length]; });

    // 전 엔티티 폴리라인 캐시 + bbox
    const cache = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const extend = p => {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    };
    for (const e of doc.entities) {
      const polys = entityPolylines(e);
      for (const poly of polys) for (const p of poly) extend(p);
      if (e.type === 'INSERT' || e.type === 'TEXT' || e.type === 'MTEXT') extend({ x: e.x, y: e.y });
      cache.push({ e, polys });
    }
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }

    const view = { scale: 1, ox: 0, oy: 0 };
    let hiliteLayers = new Set();
    let hiliteBlocks = new Set();

    function fit() {
      const w = canvas.width, h = canvas.height;
      const dw = Math.max(maxX - minX, 1e-6), dh = Math.max(maxY - minY, 1e-6);
      view.scale = Math.min(w / dw, h / dh) * 0.92;
      view.ox = minX - (w / view.scale - dw) / 2;
      view.oy = minY - (h / view.scale - dh) / 2;
      draw();
    }

    const sx = x => (x - view.ox) * view.scale;
    const sy = y => canvas.height - (y - view.oy) * view.scale;

    function draw() {
      ctx.fillStyle = '#0d1117';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const anyHilite = hiliteLayers.size > 0 || hiliteBlocks.size > 0;

      for (const { e, polys } of cache) {
        const isHi = hiliteLayers.has(e.layer) ||
          (e.type === 'INSERT' && hiliteBlocks.has(e.name));
        const color = isHi ? HILITE : (anyHilite ? DIM_COLOR : (layerColor[e.layer] || '#8b949e'));
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = isHi ? 2 : 1;

        for (const poly of polys) {
          if (poly.length < 2) continue;
          ctx.beginPath();
          ctx.moveTo(sx(poly[0].x), sy(poly[0].y));
          for (let i = 1; i < poly.length; i++) ctx.lineTo(sx(poly[i].x), sy(poly[i].y));
          if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.closed) ctx.closePath();
          ctx.stroke();
        }

        if (e.type === 'INSERT') {
          const r = isHi ? 5 : 3;
          ctx.beginPath();
          ctx.arc(sx(e.x), sy(e.y), r, 0, Math.PI * 2);
          ctx.fill();
        } else if ((e.type === 'TEXT' || e.type === 'MTEXT') && e.text) {
          const px = (e.height || 0) * view.scale;
          if (px > 5) {
            ctx.font = `${Math.min(px, 24)}px sans-serif`;
            ctx.fillText(e.text.split('\n')[0], sx(e.x), sy(e.y));
          }
        }
      }
    }

    // 팬/줌
    let dragging = false, lastX = 0, lastY = 0;
    canvas.addEventListener('mousedown', ev => { dragging = true; lastX = ev.clientX; lastY = ev.clientY; });
    root.addEventListener('mouseup', () => { dragging = false; });
    canvas.addEventListener('mousemove', ev => {
      if (!dragging) return;
      view.ox -= (ev.clientX - lastX) / view.scale;
      view.oy += (ev.clientY - lastY) / view.scale;
      lastX = ev.clientX; lastY = ev.clientY;
      draw();
    });
    canvas.addEventListener('wheel', ev => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
      const wx = view.ox + mx / view.scale;
      const wy = view.oy + (canvas.height - my) / view.scale;
      const k = ev.deltaY < 0 ? 1.2 : 1 / 1.2;
      view.scale *= k;
      view.ox = wx - mx / view.scale;
      view.oy = wy - (canvas.height - my) / view.scale;
      draw();
    }, { passive: false });

    // 터치(모바일·패드): 한 손가락 팬, 두 손가락 핀치 줌
    let touchState = null;
    const touchDist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    canvas.addEventListener('touchstart', ev => {
      ev.preventDefault();
      const t = ev.touches;
      if (t.length === 1) touchState = { mode: 'pan', x: t[0].clientX, y: t[0].clientY };
      else if (t.length >= 2) touchState = { mode: 'pinch', dist: touchDist(t) };
    }, { passive: false });
    canvas.addEventListener('touchmove', ev => {
      ev.preventDefault();
      if (!touchState) return;
      const t = ev.touches;
      if (touchState.mode === 'pan' && t.length === 1) {
        view.ox -= (t[0].clientX - touchState.x) / view.scale;
        view.oy += (t[0].clientY - touchState.y) / view.scale;
        touchState.x = t[0].clientX;
        touchState.y = t[0].clientY;
        draw();
      } else if (touchState.mode === 'pinch' && t.length >= 2) {
        const d = touchDist(t);
        if (touchState.dist > 0) {
          const rect = canvas.getBoundingClientRect();
          const mx = (t[0].clientX + t[1].clientX) / 2 - rect.left;
          const my = (t[0].clientY + t[1].clientY) / 2 - rect.top;
          const wx = view.ox + mx / view.scale;
          const wy = view.oy + (canvas.height - my) / view.scale;
          view.scale *= d / touchState.dist;
          view.ox = wx - mx / view.scale;
          view.oy = wy - (canvas.height - my) / view.scale;
          draw();
        }
        touchState.dist = d;
      }
    }, { passive: false });
    canvas.addEventListener('touchend', () => { touchState = null; });

    fit();

    return {
      fit,
      draw,
      highlight(layers, blocks) {
        hiliteLayers = new Set(layers || []);
        hiliteBlocks = new Set(blocks || []);
        draw();
      },
    };
  }

  root.DxfRender = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
