import {
  camera,
  getTokenRadius,
  grid,
  lights,
  rulesConfig,
  spellTemplates,
  tokens,
  walls,
} from './state';
import { distToWall, getWallSegments } from './wallTools';
import type {
  Bounds,
  LightSource,
  Point,
  Segment,
  SpellTemplate,
  Token,
  VisibilityHit,
  WallSegment,
  WallType,
} from './types';

export function pathfinderDistanceFt(
  c1: number,
  r1: number,
  c2: number,
  r2: number
): number {
  const dx = Math.abs(c2 - c1);
  const dy = Math.abs(r2 - r1);
  const scale = rulesConfig.feetPerSquare || 5;

  if (rulesConfig.diagonalRule === '1-1-1') {
    return Math.max(dx, dy) * scale;
  }
  if (rulesConfig.diagonalRule === 'euclidean') {
    return Math.round(Math.hypot(dx, dy) * scale);
  }
  // Default: Pathfinder 5/10/5 alternating diagonal rule
  const diag = Math.min(dx, dy);
  const ortho = Math.abs(dx - dy);
  return (ortho + diag) * scale + Math.floor(diag / 2) * scale;
}

export function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function projectPointOnSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): { x: number; y: number; t: number; dist: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return { x: x1, y: y1, t: 0, dist: Math.hypot(px - x1, py - y1) };
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const x = x1 + t * dx;
  const y = y1 + t * dy;
  return { x, y, t, dist: Math.hypot(px - x, py - y) };
}

export function findWallAt(
  wx: number,
  wy: number,
  filterType: WallType | null = null,
  isVisibleFilter?: (w: WallSegment) => boolean
): WallSegment | null {
  const hitRadius = 14 / camera.zoom;
  let best: WallSegment | null = null;
  let bestDist = hitRadius;
  for (const w of walls) {
    if (filterType && w.type !== filterType) continue;
    if (isVisibleFilter && !isVisibleFilter(w)) continue;
    const d = distToWall(wx, wy, w);
    if (d <= bestDist) {
      bestDist = d;
      best = w;
    }
  }
  return best;
}

export function raySegmentIntersect(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const sx = x2 - x1;
  const sy = y2 - y1;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-9) return Infinity;
  const qpx = x1 - ox;
  const qpy = y1 - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * dy - qpy * dx) / denom;
  if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6) return t;
  return Infinity;
}

function segmentIntersectionPoint(a: Segment, b: Segment): Point | null {
  // Fast AABB reject
  if (
    Math.max(a.x1, a.x2) < Math.min(b.x1, b.x2) - 1e-6 ||
    Math.max(b.x1, b.x2) < Math.min(a.x1, a.x2) - 1e-6 ||
    Math.max(a.y1, a.y2) < Math.min(b.y1, b.y2) - 1e-6 ||
    Math.max(b.y1, b.y2) < Math.min(a.y1, a.y2) - 1e-6
  ) {
    return null;
  }
  const rdx = a.x2 - a.x1;
  const rdy = a.y2 - a.y1;
  const sdx = b.x2 - b.x1;
  const sdy = b.y2 - b.y1;
  const denom = rdx * sdy - rdy * sdx;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = b.x1 - a.x1;
  const qpy = b.y1 - a.y1;
  const t = (qpx * sdy - qpy * sdx) / denom;
  const u = (qpx * rdy - qpy * rdx) / denom;
  if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
    return { x: a.x1 + t * rdx, y: a.y1 + t * rdy };
  }
  return null;
}

const staticWallIntersectionsCache = new WeakMap<Segment[], Point[]>();

function getStaticWallIntersections(blockingSegs: Segment[]): Point[] {
  const cached = staticWallIntersectionsCache.get(blockingSegs);
  if (cached) return cached;
  const pts: Point[] = [];
  for (let i = 0; i < blockingSegs.length; i++) {
    for (let j = i + 1; j < blockingSegs.length; j++) {
      const ix = segmentIntersectionPoint(blockingSegs[i], blockingSegs[j]);
      if (ix) pts.push(ix);
    }
  }
  staticWallIntersectionsCache.set(blockingSegs, pts);
  return pts;
}

export function computeVisibilityPolygon(
  ox: number,
  oy: number,
  blockingSegs: Segment[],
  bounds: Bounds
): VisibilityHit[] {
  const { left, top, right, bottom } = bounds;
  const boundSegs: Segment[] = [
    { x1: left, y1: top, x2: right, y2: top },
    { x1: right, y1: top, x2: right, y2: bottom },
    { x1: right, y1: bottom, x2: left, y2: bottom },
    { x1: left, y1: bottom, x2: left, y2: top },
  ];
  const allSegs: Segment[] = [...blockingSegs, ...boundSegs];

  const points: Point[] = [];
  const seen = new Set<string>();
  const addPoint = (px: number, py: number) => {
    const key = `${Math.round(px * 100)},${Math.round(py * 100)}`;
    if (!seen.has(key)) {
      seen.add(key);
      points.push({ x: px, y: py });
    }
  };
  for (const s of allSegs) {
    addPoint(s.x1, s.y1);
    addPoint(s.x2, s.y2);
  }
  // Reuse cached static wall-wall intersections; only intersect walls with the 4 bounds edges per call
  for (const pt of getStaticWallIntersections(blockingSegs)) {
    addPoint(pt.x, pt.y);
  }
  for (const w of blockingSegs) {
    for (const b of boundSegs) {
      const ix = segmentIntersectionPoint(w, b);
      if (ix) addPoint(ix.x, ix.y);
    }
  }

  const hits: VisibilityHit[] = [];
  for (const pt of points) {
    const baseAngle = Math.atan2(pt.y - oy, pt.x - ox);
    for (const offset of [-0.0002, 0, 0.0002]) {
      const angle = baseAngle + offset;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      let minT = Infinity;
      for (const s of allSegs) {
        const t = raySegmentIntersect(ox, oy, dx, dy, s.x1, s.y1, s.x2, s.y2);
        if (t < minT) minT = t;
      }
      if (isFinite(minT)) {
        hits.push({
          x: ox + dx * minT,
          y: oy + dy * minT,
          angle,
        });
      }
    }
  }

  hits.sort((a, b) => a.angle - b.angle);
  return hits;
}

export function pointInPolygon(
  px: number,
  py: number,
  poly: Point[]
): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function findTokenAt(
  x: number,
  y: number,
  isVisibleFilter?: (t: Token) => boolean,
  minHitRadius = 0
): Token | null {
  const defaultR = getTokenRadius();
  // First pass: exact hit inside token circle, top-to-bottom
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (isVisibleFilter && !isVisibleFilter(t)) continue;
    const r = t.size ?? defaultR;
    const dx = x - t.x;
    const dy = y - t.y;
    if (dx * dx + dy * dy <= r * r) {
      return t;
    }
  }
  // Second pass (touch slop): closest token within expanded hit radius
  if (minHitRadius > 0) {
    let best: Token | null = null;
    let bestDistSq = Infinity;
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      if (isVisibleFilter && !isVisibleFilter(t)) continue;
      const r = Math.max(t.size ?? defaultR, minHitRadius);
      const dx = x - t.x;
      const dy = y - t.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= r * r && dSq < bestDistSq) {
        best = t;
        bestDistSq = dSq;
      }
    }
    return best;
  }
  return null;
}

export function resolveLightPosition(light: LightSource): Point {
  if (light.attachedTokenId !== null) {
    const parent = tokens.find((t) => t.id === light.attachedTokenId);
    if (parent) return { x: parent.x, y: parent.y };
  }
  return { x: light.x, y: light.y };
}

export function findLightAt(
  x: number,
  y: number,
  isVisibleFilter?: (l: LightSource) => boolean
): LightSource | null {
  const hitR = Math.max(14, gridSizeFallback() * 0.25);
  for (let i = lights.length - 1; i >= 0; i--) {
    const l = lights[i];
    if (l.attachedTokenId !== null) continue;
    if (isVisibleFilter && !isVisibleFilter(l)) continue;
    const dx = x - l.x;
    const dy = y - l.y;
    if (dx * dx + dy * dy <= hitR * hitR) {
      return l;
    }
  }
  return null;
}

function gridSizeFallback(): number {
  return Math.max(16, getTokenRadius() / 0.4);
}

export function snapToGridIntersection(wx: number, wy: number): Point {
  const gs = Math.max(1, grid.size);
  return {
    x: Math.round((wx - grid.offsetX) / gs) * gs + grid.offsetX,
    y: Math.round((wy - grid.offsetY) / gs) * gs + grid.offsetY,
  };
}

export function snapToGridCenter(wx: number, wy: number): Point {
  const gs = Math.max(1, grid.size);
  const col = Math.floor((wx - grid.offsetX) / gs);
  const row = Math.floor((wy - grid.offsetY) / gs);
  return {
    x: col * gs + grid.offsetX + gs / 2,
    y: row * gs + grid.offsetY + gs / 2,
  };
}

function normalizeAngleDelta(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

export function resolveTemplateOrigin(
  tpl: Pick<SpellTemplate, 'x' | 'y' | 'attachedTokenId'>
): Point {
  if (tpl.attachedTokenId != null) {
    const tok = tokens.find((t) => t.id === tpl.attachedTokenId);
    if (tok) return { x: tok.x, y: tok.y };
  }
  return { x: tpl.x, y: tpl.y };
}

export function getTemplateVisibilityPolygon(
  tpl: Pick<SpellTemplate, 'x' | 'y' | 'sizeFt' | 'clipWalls' | 'attachedTokenId'>
): VisibilityHit[] | null {
  if (tpl.clipWalls === false) return null;
  const blockingWalls = walls.filter((w) => w.type === 'wall' || !w.open);
  if (blockingWalls.length === 0) return null;
  const origin = resolveTemplateOrigin(tpl);
  const gs = Math.max(1, grid.size);
  const scale = rulesConfig.feetPerSquare || 5;
  const extent = Math.max(gs * 2, (tpl.sizeFt / scale) * gs + gs * 2);
  const bounds: Bounds = {
    left: origin.x - extent,
    top: origin.y - extent,
    right: origin.x + extent,
    bottom: origin.y + extent,
  };
  const blockingSegs = blockingWalls
    .flatMap((w) => getWallSegments(w))
    .filter(
      (s) =>
        Math.max(s.x1, s.x2) >= bounds.left &&
        Math.min(s.x1, s.x2) <= bounds.right &&
        Math.max(s.y1, s.y2) >= bounds.top &&
        Math.min(s.y1, s.y2) <= bounds.bottom
    );
  if (blockingSegs.length === 0) return null;
  return computeVisibilityPolygon(origin.x, origin.y, blockingSegs, bounds);
}

export function getSpellTemplateCells(
  tpl: Pick<
    SpellTemplate,
    'kind' | 'x' | 'y' | 'sizeFt' | 'angleRad' | 'clipWalls' | 'attachedTokenId'
  >,
  visPolyOverride?: VisibilityHit[] | null
): Array<{ col: number; row: number }> {
  const gs = Math.max(1, grid.size);
  const scale = rulesConfig.feetPerSquare || 5;
  const squares = Math.max(1, tpl.sizeFt / scale);
  const radiusPx = squares * gs;
  const origin = resolveTemplateOrigin(tpl);
  const visPoly =
    visPolyOverride !== undefined
      ? visPolyOverride
      : getTemplateVisibilityPolygon(tpl);
  const cells: Array<{ col: number; row: number }> = [];

  const inLoE = (cx: number, cy: number): boolean => {
    if (!visPoly || visPoly.length < 3) return true;
    return pointInPolygon(cx, cy, visPoly);
  };

  if (tpl.kind === 'radius') {
    const minCol = Math.floor((origin.x - radiusPx - grid.offsetX) / gs) - 1;
    const maxCol = Math.ceil((origin.x + radiusPx - grid.offsetX) / gs) + 1;
    const minRow = Math.floor((origin.y - radiusPx - grid.offsetY) / gs) - 1;
    const maxRow = Math.ceil((origin.y + radiusPx - grid.offsetY) / gs) + 1;
    const maxDist = radiusPx + 1e-3;
    for (let c = minCol; c <= maxCol; c++) {
      const cx = c * gs + grid.offsetX + gs / 2;
      for (let r = minRow; r <= maxRow; r++) {
        const cy = r * gs + grid.offsetY + gs / 2;
        if (Math.hypot(cx - origin.x, cy - origin.y) <= maxDist && inLoE(cx, cy)) {
          cells.push({ col: c, row: r });
        }
      }
    }
    return cells;
  }

  if (tpl.kind === 'cube') {
    const halfPx = radiusPx / 2;
    const minX = origin.x - halfPx;
    const maxX = origin.x + halfPx;
    const minY = origin.y - halfPx;
    const maxY = origin.y + halfPx;
    const minCol = Math.floor((minX - grid.offsetX) / gs) - 1;
    const maxCol = Math.ceil((maxX - grid.offsetX) / gs) + 1;
    const minRow = Math.floor((minY - grid.offsetY) / gs) - 1;
    const maxRow = Math.ceil((maxY - grid.offsetY) / gs) + 1;
    for (let c = minCol; c <= maxCol; c++) {
      const cx = c * gs + grid.offsetX + gs / 2;
      if (cx < minX - 1e-3 || cx > maxX + 1e-3) continue;
      for (let r = minRow; r <= maxRow; r++) {
        const cy = r * gs + grid.offsetY + gs / 2;
        if (cy >= minY - 1e-3 && cy <= maxY + 1e-3 && inLoE(cx, cy)) {
          cells.push({ col: c, row: r });
        }
      }
    }
    return cells;
  }

  if (tpl.kind === 'cone') {
    const minCol = Math.floor((origin.x - radiusPx - grid.offsetX) / gs) - 1;
    const maxCol = Math.ceil((origin.x + radiusPx - grid.offsetX) / gs) + 1;
    const minRow = Math.floor((origin.y - radiusPx - grid.offsetY) / gs) - 1;
    const maxRow = Math.ceil((origin.y + radiusPx - grid.offsetY) / gs) + 1;
    const maxDist = radiusPx + 1e-3;
    const halfArc = Math.PI / 4 + 1e-3;
    for (let c = minCol; c <= maxCol; c++) {
      const cx = c * gs + grid.offsetX + gs / 2;
      for (let r = minRow; r <= maxRow; r++) {
        const cy = r * gs + grid.offsetY + gs / 2;
        const dx = cx - origin.x;
        const dy = cy - origin.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= 1e-3 || dist > maxDist) continue;
        const ang = Math.atan2(dy, dx);
        if (normalizeAngleDelta(ang, tpl.angleRad) <= halfArc && inLoE(cx, cy)) {
          cells.push({ col: c, row: r });
        }
      }
    }
    return cells;
  }

  // Line: 5 ft wide beam extending sizeFt from origin along angleRad
  const x2 = origin.x + Math.cos(tpl.angleRad) * radiusPx;
  const y2 = origin.y + Math.sin(tpl.angleRad) * radiusPx;
  const pad = gs;
  const minCol = Math.floor((Math.min(origin.x, x2) - pad - grid.offsetX) / gs);
  const maxCol = Math.ceil((Math.max(origin.x, x2) + pad - grid.offsetX) / gs);
  const minRow = Math.floor((Math.min(origin.y, y2) - pad - grid.offsetY) / gs);
  const maxRow = Math.ceil((Math.max(origin.y, y2) + pad - grid.offsetY) / gs);
  const halfWidth = gs * 0.5 - 0.5;
  for (let c = minCol; c <= maxCol; c++) {
    const cx = c * gs + grid.offsetX + gs / 2;
    for (let r = minRow; r <= maxRow; r++) {
      const cy = r * gs + grid.offsetY + gs / 2;
      if (
        distToSegment(cx, cy, origin.x, origin.y, x2, y2) <= halfWidth &&
        inLoE(cx, cy)
      ) {
        cells.push({ col: c, row: r });
      }
    }
  }
  return cells;
}

export function getTokensInSpellTemplate(
  tpl: Pick<
    SpellTemplate,
    'kind' | 'x' | 'y' | 'sizeFt' | 'angleRad' | 'clipWalls' | 'attachedTokenId'
  >,
  isVisibleFilter?: (t: Token) => boolean,
  cellsOverride?: Array<{ col: number; row: number }>
): Token[] {
  const gs = Math.max(1, grid.size);
  const cells = cellsOverride ?? getSpellTemplateCells(tpl);
  if (cells.length === 0) return [];
  const cellSet = new Set(cells.map((c) => `${c.col},${c.row}`));
  const hit: Token[] = [];
  for (const tok of tokens) {
    if (isVisibleFilter && !isVisibleFilter(tok)) continue;
    const col = Math.floor((tok.x - grid.offsetX) / gs);
    const row = Math.floor((tok.y - grid.offsetY) / gs);
    if (cellSet.has(`${col},${row}`)) {
      hit.push(tok);
      continue;
    }
    // Also check multi-square Large+ token footprint corners
    const r = tok.size ?? getTokenRadius();
    if (r > gs * 0.55) {
      const minC = Math.floor((tok.x - r * 0.75 - grid.offsetX) / gs);
      const maxC = Math.floor((tok.x + r * 0.75 - grid.offsetX) / gs);
      const minR = Math.floor((tok.y - r * 0.75 - grid.offsetY) / gs);
      const maxR = Math.floor((tok.y + r * 0.75 - grid.offsetY) / gs);
      let found = false;
      for (let c = minC; c <= maxC && !found; c++) {
        for (let rr = minR; rr <= maxR; rr++) {
          if (cellSet.has(`${c},${rr}`)) {
            found = true;
            break;
          }
        }
      }
      if (found) hit.push(tok);
    }
  }
  return hit;
}

export function findSpellTemplateAt(x: number, y: number): SpellTemplate | null {
  const gs = Math.max(1, grid.size);
  const scale = rulesConfig.feetPerSquare || 5;
  for (let i = spellTemplates.length - 1; i >= 0; i--) {
    const t = spellTemplates[i];
    const origin = resolveTemplateOrigin(t);
    const lenPx = Math.max(gs * 0.5, (t.sizeFt / scale) * gs);
    if (t.kind === 'radius') {
      if (Math.hypot(x - origin.x, y - origin.y) <= lenPx) return t;
    } else if (t.kind === 'cube') {
      const half = lenPx / 2;
      if (
        Math.abs(x - origin.x) <= half &&
        Math.abs(y - origin.y) <= half
      ) {
        return t;
      }
    } else if (t.kind === 'cone') {
      const dx = x - origin.x;
      const dy = y - origin.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= lenPx && (dist < gs * 0.35 || normalizeAngleDelta(Math.atan2(dy, dx), t.angleRad) <= Math.PI / 4 + 0.02)) {
        return t;
      }
    } else if (t.kind === 'line') {
      const x2 = origin.x + Math.cos(t.angleRad) * lenPx;
      const y2 = origin.y + Math.sin(t.angleRad) * lenPx;
      if (distToSegment(x, y, origin.x, origin.y, x2, y2) <= gs * 0.55) {
        return t;
      }
    }
  }
  return null;
}
