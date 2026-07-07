/**
 * CostEyeMo — 경량 ASCII DXF 파서
 *
 * 수량산출에 필요한 엔티티만 정규화해서 뽑는다:
 *   LINE, LWPOLYLINE, POLYLINE(+VERTEX), ARC, CIRCLE, INSERT, TEXT, MTEXT, DIMENSION, HATCH
 * + HEADER($INSUNITS/$ACADVER), LAYER 테이블, BLOCK 목록.
 *
 * 지원하지 않거나 근사 처리한 것은 entity.approx / doc.warnings 에 정직하게 남긴다
 * (DESIGN.md §8-2: 모르는 것을 아는 척하지 않는다).
 */
(function (root) {
  'use strict';

  function tokenize(text) {
    // DXF는 "그룹코드 줄 + 값 줄" 쌍의 반복
    const lines = text.split(/\r\n|\r|\n/);
    const tags = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = parseInt(lines[i].trim(), 10);
      if (Number.isNaN(code)) {
        // 줄 어긋남 — 다음 줄에서 재동기화 시도
        i -= 1;
        continue;
      }
      tags.push({ code, value: lines[i + 1] });
    }
    return tags;
  }

  function num(v) {
    const n = parseFloat(v);
    return Number.isNaN(n) ? 0 : n;
  }

  /** slice(엔티티 태그 배열)에서 첫 매칭 코드 값 */
  function first(slice, code, fallback) {
    for (const t of slice) if (t.code === code) return t.value;
    return fallback;
  }

  function commonProps(slice) {
    const p = {
      layer: (first(slice, 8, '0') || '0').trim(),
      handle: first(slice, 5, null),
    };
    // 페이퍼공간(도곽·표제란) 엔티티는 수량 측정에서 제외해야 한다
    if ((first(slice, 67, '0') || '0').trim() === '1') p.paperSpace = true;
    // 개별 불가시 엔티티(60=1)도 화면에 안 보이므로 측정 제외 대상
    if ((first(slice, 60, '0') || '0').trim() === '1') p.invisible = true;
    // OCS 압출방향이 +Z가 아니면 2D 평면 계산이 어긋날 수 있음 → 근사 플래그
    const ez = first(slice, 230, null);
    if (ez !== null && Math.abs(num(ez) - 1) > 1e-9) p.approx = true;
    return p;
  }

  // ── 엔티티별 해석기 ──────────────────────────────────────────────

  function readLine(slice) {
    if (first(slice, 10) === undefined || first(slice, 11) === undefined) return null; // 좌표 결손 — 0으로 오독 금지
    return Object.assign(commonProps(slice), {
      type: 'LINE',
      x1: num(first(slice, 10)), y1: num(first(slice, 20)),
      x2: num(first(slice, 11)), y2: num(first(slice, 21)),
      // 입상관(라이저) 등 z 성분 — 무시하면 수직 배관 길이가 0이 된다
      z1: num(first(slice, 30, '0')), z2: num(first(slice, 31, '0')),
    });
  }

  function readLwpolyline(slice) {
    const flags = parseInt(first(slice, 70, '0'), 10) || 0;
    const vertices = [];
    let cur = null;
    for (const t of slice) {
      if (t.code === 10) { cur = { x: num(t.value), y: 0, bulge: 0 }; vertices.push(cur); }
      else if (t.code === 20 && cur) cur.y = num(t.value);
      else if (t.code === 42 && cur) cur.bulge = num(t.value);
    }
    return Object.assign(commonProps(slice), {
      type: 'LWPOLYLINE', closed: !!(flags & 1), vertices,
    });
  }

  function readArc(slice) {
    if (first(slice, 40) === undefined) return null; // 반지름 결손
    return Object.assign(commonProps(slice), {
      type: 'ARC',
      cx: num(first(slice, 10)), cy: num(first(slice, 20)),
      r: num(first(slice, 40)),
      startAngle: num(first(slice, 50)), endAngle: num(first(slice, 51)),
    });
  }

  function readCircle(slice) {
    if (first(slice, 40) === undefined) return null; // 반지름 결손
    return Object.assign(commonProps(slice), {
      type: 'CIRCLE',
      cx: num(first(slice, 10)), cy: num(first(slice, 20)), r: num(first(slice, 40)),
    });
  }

  function readInsert(slice) {
    return Object.assign(commonProps(slice), {
      type: 'INSERT',
      name: (first(slice, 2, '') || '').trim(),
      x: num(first(slice, 10)), y: num(first(slice, 20)),
      xscale: num(first(slice, 41, '1')) || 1,
      yscale: num(first(slice, 42, '1')) || 1,
      rotation: num(first(slice, 50, '0')),
      // 배열 삽입(MINSERT 계열): 열×행 반복 — 개수 산정 시 곱해야 한다
      cols: parseInt(first(slice, 70, '1'), 10) || 1,
      rows: parseInt(first(slice, 71, '1'), 10) || 1,
    });
  }

  function cleanMtext(s) {
    return s
      .replace(/\\P/g, '\n')
      .replace(/\\[LlOoKk]/g, '')
      .replace(/\\[fF][^;]*;/g, '')
      .replace(/\\[HhWwQqCcTtAa][\d.]+;/g, '')
      .replace(/[{}]/g, '');
  }

  function readText(slice, type) {
    let text;
    if (type === 'MTEXT') {
      // 3번 코드(연속 청크)들 + 마지막 1번 코드 순서로 연결
      let chunks = '';
      for (const t of slice) if (t.code === 3) chunks += t.value;
      chunks += first(slice, 1, '');
      text = cleanMtext(chunks);
    } else {
      text = first(slice, 1, '');
    }
    return Object.assign(commonProps(slice), {
      type,
      text,
      x: num(first(slice, 10)), y: num(first(slice, 20)),
      height: num(first(slice, 40, '0')),
    });
  }

  function readDimension(slice) {
    const override = first(slice, 1, '');
    return Object.assign(commonProps(slice), {
      type: 'DIMENSION',
      measurement: num(first(slice, 42, '0')), // 실측값 (치수 텍스트 오버라이드와 별개)
      textOverride: override && override !== '<>' ? override : null,
      x: num(first(slice, 10)), y: num(first(slice, 20)),
    });
  }

  /** HATCH 경계 경로 — 순차 커서로 읽는다 (10/20 코드가 문맥에 따라 재사용되므로). */
  function readHatch(slice, warnings) {
    const ent = Object.assign(commonProps(slice), {
      type: 'HATCH',
      pattern: (first(slice, 2, '') || '').trim(),
      solid: (parseInt(first(slice, 70, '0'), 10) || 0) === 1,
      paths: [],
    });
    let i = slice.findIndex(t => t.code === 91);
    if (i < 0) { ent.approx = true; return ent; }
    const numPaths = parseInt(slice[i].value, 10) || 0;
    i++;
    const at = () => slice[i];
    const take = code => { // 다음 태그가 code면 소비, 아니면 null
      if (i < slice.length && slice[i].code === code) return slice[i++].value;
      return null;
    };

    for (let p = 0; p < numPaths && i < slice.length; p++) {
      const flagStr = take(92);
      if (flagStr === null) { ent.approx = true; break; }
      const flag = parseInt(flagStr, 10) || 0;
      const path = { polyline: !!(flag & 2), vertices: [], edges: [], approx: false };

      if (path.polyline) {
        take(72); // has-bulge 플래그 (있어도 42 존재 여부로 판단)
        const closed = take(73);
        path.closed = closed === null ? true : closed.trim() !== '0';
        const nv = parseInt(take(93) || '0', 10);
        for (let v = 0; v < nv && i < slice.length; v++) {
          const x = take(10), y = take(20);
          const b = take(42);
          path.vertices.push({ x: num(x), y: num(y), bulge: b === null ? 0 : num(b) });
        }
      } else {
        const ne = parseInt(take(93) || '0', 10);
        for (let e = 0; e < ne && i < slice.length; e++) {
          const etype = parseInt(take(72) || '0', 10);
          if (etype === 1) { // line
            path.edges.push({
              kind: 'line',
              x1: num(take(10)), y1: num(take(20)),
              x2: num(take(11)), y2: num(take(21)),
            });
          } else if (etype === 2) { // circular arc
            path.edges.push({
              kind: 'arc',
              cx: num(take(10)), cy: num(take(20)),
              r: num(take(40)),
              startAngle: num(take(50)), endAngle: num(take(51)),
              ccw: (take(73) || '1').trim() !== '0',
            });
          } else { // ellipse(3)/spline(4) — 근사 불가로 표기하고 경로 해석 중단
            path.approx = true;
            ent.approx = true;
            warnings.push(`HATCH ${ent.handle || ''}: 타원/스플라인 경계는 미지원(근사 표기)`);
            break;
          }
        }
      }
      // 경로 꼬리: 97(경계 참조 수) + 330 핸들들 스킵
      const nRefs = parseInt(take(97) || '0', 10);
      for (let rIdx = 0; rIdx < nRefs; rIdx++) take(330);
      ent.paths.push(path);
      if (path.approx) break;
    }
    return ent;
  }

  // ── 섹션 파서 ────────────────────────────────────────────────────

  function parse(text) {
    if (/^AutoCAD Binary DXF/.test(text)) {
      throw new Error('바이너리 DXF입니다. CAD에서 ASCII DXF(R2013 이상 권장)로 다시 저장해 주세요.');
    }
    const tags = tokenize(text);
    if (!tags.length) throw new Error('DXF 태그를 읽지 못했습니다. 파일이 손상되었거나 DXF가 아닙니다.');

    const doc = {
      header: { insunits: null, acadver: null },
      layers: [],
      blocks: {},
      entities: [],
      warnings: [],
      stats: { skipped: {}, skippedByLayer: {} },
    };

    let i = 0;
    const n = tags.length;

    function collectEntitySlice() {
      // 현재 위치(엔티티 타입 태그 다음)부터 다음 code 0 직전까지
      const slice = [];
      while (i < n && tags[i].code !== 0) slice.push(tags[i++]);
      return slice;
    }

    function readEntity(type, container) {
      const slice = collectEntitySlice();
      let ent = null;
      switch (type) {
        case 'LINE': ent = readLine(slice); break;
        case 'LWPOLYLINE': ent = readLwpolyline(slice); break;
        case 'ARC': ent = readArc(slice); break;
        case 'CIRCLE': ent = readCircle(slice); break;
        case 'INSERT': ent = readInsert(slice); break;
        case 'TEXT': ent = readText(slice, 'TEXT'); break;
        case 'MTEXT': ent = readText(slice, 'MTEXT'); break;
        case 'DIMENSION': ent = readDimension(slice); break;
        case 'HATCH': ent = readHatch(slice, doc.warnings); break;
        case 'POLYLINE': {
          const flags = parseInt(first(slice, 70, '0'), 10) || 0;
          ent = Object.assign(commonProps(slice), {
            type: 'POLYLINE', closed: !!(flags & 1), vertices: [],
          });
          if (flags & (8 | 16 | 64)) { // 3D 폴리라인/메시 — 평면 수량엔 부적합
            ent.approx = true;
            doc.warnings.push(`POLYLINE ${ent.handle || ''}: 3D/메시 폴리라인은 근사 표기`);
          }
          // 뒤따르는 VERTEX ... SEQEND 소비
          while (i < n && tags[i].code === 0) {
            const sub = tags[i].value.trim();
            if (sub === 'VERTEX') {
              i++;
              const vs = collectEntitySlice();
              ent.vertices.push({
                x: num(first(vs, 10)), y: num(first(vs, 20)),
                bulge: num(first(vs, 42, '0')),
              });
            } else if (sub === 'SEQEND') {
              i++; collectEntitySlice();
              break;
            } else break;
          }
          break;
        }
        default: {
          doc.stats.skipped[type] = (doc.stats.skipped[type] || 0) + 1;
          // 레이어별 미해석 통계 — 측정 결과에 "이 레이어에서 빠진 것"을 표시하기 위함
          const skLayer = (first(slice, 8, '0') || '0').trim();
          const byLayer = doc.stats.skippedByLayer[skLayer] || (doc.stats.skippedByLayer[skLayer] = {});
          byLayer[type] = (byLayer[type] || 0) + 1;
          return;
        }
      }
      if (!ent) { // 필수 좌표/반지름 결손 — 0으로 오독하지 않고 제외 + 경고
        doc.warnings.push(`${type} 엔티티 1개: 필수 좌표 결손으로 제외`);
        return;
      }
      container.push(ent);
    }

    while (i < n) {
      const t = tags[i];
      if (t.code !== 0) { i++; continue; }
      const v = t.value.trim();

      if (v === 'SECTION') {
        i++;
        const name = (i < n && tags[i].code === 2) ? tags[i].value.trim() : '';
        i++;

        if (name === 'HEADER') {
          let varName = null;
          while (i < n && !(tags[i].code === 0 && tags[i].value.trim() === 'ENDSEC')) {
            const h = tags[i];
            if (h.code === 9) varName = h.value.trim();
            else if (varName === '$INSUNITS' && h.code === 70) doc.header.insunits = parseInt(h.value, 10);
            else if (varName === '$ACADVER' && h.code === 1) doc.header.acadver = h.value.trim();
            i++;
          }
        } else if (name === 'TABLES') {
          while (i < n && !(tags[i].code === 0 && tags[i].value.trim() === 'ENDSEC')) {
            if (tags[i].code === 0 && tags[i].value.trim() === 'LAYER') {
              i++;
              const slice = collectEntitySlice();
              const lname = first(slice, 2, null);
              if (lname !== null) {
                const rawColor = parseInt(first(slice, 62, '7'), 10);
                const flags = parseInt(first(slice, 70, '0'), 10) || 0;
                doc.layers.push({
                  name: lname.trim(),
                  colorIndex: Number.isNaN(rawColor) ? 7 : Math.abs(rawColor),
                  flags,
                  frozen: !!(flags & 1),          // 동결 레이어 — 화면·출력에 안 보임
                  off: !Number.isNaN(rawColor) && rawColor < 0, // 꺼진 레이어 (62 음수)
                });
              }
            } else i++;
          }
        } else if (name === 'BLOCKS') {
          let curBlock = null;
          while (i < n && !(tags[i].code === 0 && tags[i].value.trim() === 'ENDSEC')) {
            if (tags[i].code === 0) {
              const bv = tags[i].value.trim();
              if (bv === 'BLOCK') {
                i++;
                const slice = collectEntitySlice();
                const bname = (first(slice, 2, '') || '').trim();
                curBlock = { name: bname, entityCount: 0 };
                if (bname && !bname.startsWith('*')) doc.blocks[bname] = curBlock;
                continue;
              }
              if (bv === 'ENDBLK') { curBlock = null; }
              else if (curBlock) curBlock.entityCount++;
            }
            i++;
          }
        } else if (name === 'ENTITIES') {
          while (i < n && !(tags[i].code === 0 && tags[i].value.trim() === 'ENDSEC')) {
            if (tags[i].code === 0) {
              const etype = tags[i].value.trim();
              i++;
              readEntity(etype, doc.entities);
            } else i++;
          }
        } else {
          // OBJECTS/CLASSES 등은 통째로 스킵
          while (i < n && !(tags[i].code === 0 && tags[i].value.trim() === 'ENDSEC')) i++;
        }
      } else if (v === 'EOF') {
        break;
      } else {
        i++;
      }
    }

    return doc;
  }

  /** $INSUNITS → 단위 문자열 (모르면 null — 사용자 확인 필요) */
  const INSUNITS = { 0: null, 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm', 7: 'km' };

  const DxfParse = { parse, tokenize, INSUNITS };
  root.DxfParse = DxfParse;
  if (typeof module !== 'undefined' && module.exports) module.exports = DxfParse;
})(typeof globalThis !== 'undefined' ? globalThis : this);
