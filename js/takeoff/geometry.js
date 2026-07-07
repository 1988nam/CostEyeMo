/**
 * CostEyeMo — 기하 엔진 (결정적 계산 코어)
 *
 * 수량 산출의 모든 숫자는 이 모듈의 닫힌 형식(closed-form) 계산으로 나온다.
 * LLM은 이 값을 절대 만들지 않는다 (DESIGN.md §8-1).
 *
 * DXF bulge 규약 (Autodesk 공식):
 *   bulge = tan(θ/4), θ = 호의 사이각. 양수면 시작→끝이 반시계(CCW), 1이면 반원.
 *   sagitta(활줄 높이) = |bulge| * chord / 2, 양수 bulge는 진행방향 기준 오른쪽으로 부푼다.
 */
(function (root) {
  'use strict';

  const EPS = 1e-12;

  function dist(p, q) {
    return Math.hypot(q.x - p.x, q.y - p.y);
  }

  /**
   * bulge 세그먼트의 호 정보.
   * @returns {radius, theta(부호있는 사이각 rad), arcLength, segmentArea(부호있는 활꼴 면적),
   *           center:{x,y}|null, startAngle(rad)|null}
   */
  function bulgeArc(p1, p2, bulge) {
    const chord = dist(p1, p2);
    if (!bulge || Math.abs(bulge) < EPS || chord < EPS) {
      return { radius: 0, theta: 0, arcLength: chord, segmentArea: 0, center: null, startAngle: null };
    }
    const theta = 4 * Math.atan(bulge); // 부호 유지: >0 CCW, <0 CW
    const absTheta = Math.abs(theta);
    const radius = chord / (2 * Math.sin(absTheta / 2));
    const arcLength = radius * absTheta;
    // 활꼴 면적 (θ-sinθ)는 홀함수라 부호가 그대로 실린다.
    const segmentArea = (radius * radius / 2) * (theta - Math.sin(theta));

    // 중심: 현의 왼쪽 법선 n, sagitta s = b*c/2. 양수 bulge는 오른쪽으로 부풀므로
    // 호 중간점(apex) = mid - n*s, 중심 = apex + n*sign(b)*r
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const nx = -dy / chord, ny = dx / chord; // 왼쪽 법선
    const s = bulge * chord / 2;
    const apexX = (p1.x + p2.x) / 2 - nx * s;
    const apexY = (p1.y + p2.y) / 2 - ny * s;
    const sgn = bulge > 0 ? 1 : -1;
    const cx = apexX + nx * sgn * radius;
    const cy = apexY + ny * sgn * radius;
    const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
    return { radius, theta, arcLength, segmentArea, center: { x: cx, y: cy }, startAngle };
  }

  /**
   * 폴리라인 전개 길이. vertices: [{x, y, bulge?}], closed면 마지막→첫 세그먼트 포함.
   */
  function polylineLength(vertices, closed) {
    if (!vertices || vertices.length < 2) return 0;
    let len = 0;
    const n = vertices.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const p1 = vertices[i];
      const p2 = vertices[(i + 1) % n];
      len += bulgeArc(p1, p2, p1.bulge || 0).arcLength;
    }
    return len;
  }

  /**
   * 닫힌 폴리라인의 면적 (bulge 호 포함). 신발끈 공식 + 활꼴 면적 보정, 절댓값 반환.
   */
  function polylineArea(vertices) {
    if (!vertices || vertices.length < 2) return 0;
    const n = vertices.length;
    let shoelace = 0;
    let segments = 0;
    for (let i = 0; i < n; i++) {
      const p1 = vertices[i];
      const p2 = vertices[(i + 1) % n];
      shoelace += p1.x * p2.y - p2.x * p1.y;
      segments += bulgeArc(p1, p2, p1.bulge || 0).segmentArea;
    }
    return Math.abs(shoelace / 2 + segments);
  }

  /** DXF ARC(항상 시작각→끝각 CCW, 도 단위)의 호 길이. */
  function arcLength(radius, startDeg, endDeg) {
    let sweep = (endDeg - startDeg) % 360;
    if (sweep <= 0) sweep += 360;
    return radius * sweep * Math.PI / 180;
  }

  /** bulge 세그먼트를 선분 열로 근사 (렌더링 전용 — 수량 계산에는 쓰지 않는다). */
  function sampleBulge(p1, p2, bulge, maxStepDeg) {
    const arc = bulgeArc(p1, p2, bulge);
    if (!arc.center) return [p1, p2];
    const step = (maxStepDeg || 6) * Math.PI / 180;
    const steps = Math.max(2, Math.ceil(Math.abs(arc.theta) / step));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const a = arc.startAngle + arc.theta * (i / steps);
      pts.push({ x: arc.center.x + arc.radius * Math.cos(a), y: arc.center.y + arc.radius * Math.sin(a) });
    }
    return pts;
  }

  /** DXF ARC를 선분 열로 근사 (렌더링 전용). */
  function sampleArc(cx, cy, r, startDeg, endDeg, maxStepDeg) {
    let sweep = (endDeg - startDeg) % 360;
    if (sweep <= 0) sweep += 360;
    const start = startDeg * Math.PI / 180;
    const sweepRad = sweep * Math.PI / 180;
    const step = (maxStepDeg || 6) * Math.PI / 180;
    const steps = Math.max(2, Math.ceil(sweepRad / step));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const a = start + sweepRad * (i / steps);
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
  }

  /**
   * 닫힌 다각형의 자기교차 여부 (인접·공유 꼭짓점 제외한 변끼리의 순수 교차).
   * 자기교차 시 신발끈 면적이 상쇄되어 조용히 작아지므로 근사 플래그의 근거로 쓴다.
   * O(n²) — 꼭짓점 400개 초과 시 검사 생략(null 반환 = 판단 불가).
   */
  function selfIntersects(points) {
    const n = points.length;
    if (n < 4) return false;
    if (n > 400) return null;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const properCross = (p1, p2, q1, q2) => {
      const d1 = cross(q1, q2, p1), d2 = cross(q1, q2, p2);
      const d3 = cross(p1, p2, q1), d4 = cross(p1, p2, q2);
      return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
    };
    for (let i = 0; i < n; i++) {
      const a1 = points[i], a2 = points[(i + 1) % n];
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue; // 첫 변과 마지막 변은 인접
        const b1 = points[j], b2 = points[(j + 1) % n];
        if (properCross(a1, a2, b1, b2)) return true;
      }
    }
    return false;
  }

  /** 점의 다각형 내부 판정 (레이 캐스팅) — 해치 다중경로의 중첩(구멍) 판정용 */
  function pointInPolygon(pt, points) {
    let inside = false;
    const n = points.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = points[i], b = points[j];
      if ((a.y > pt.y) !== (b.y > pt.y) &&
          pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) {
        inside = !inside;
      }
    }
    return inside;
  }

  const Geometry = { dist, bulgeArc, polylineLength, polylineArea, arcLength, sampleBulge, sampleArc, selfIntersects, pointInPolygon };

  root.Geometry = Geometry;
  if (typeof module !== 'undefined' && module.exports) module.exports = Geometry;
})(typeof globalThis !== 'undefined' ? globalThis : this);
