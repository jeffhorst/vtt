import {
  camera,
  isEffectiveGmMapView,
  los,
  runtime,
  walls,
} from './state';
import type {
  Point,
  Segment,
  WallSegment,
  WallSnapIndicator,
} from './types';

// --- Segment Primitives (shared without circular imports) ---

function distToSeg(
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

function projOnSeg(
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

function segsProperlyOrTouchIntersect(s1: Segment, s2: Segment, eps = 1.5): boolean {
  if (
    distToSeg(s1.x1, s1.y1, s2.x1, s2.y1, s2.x2, s2.y2) <= eps ||
    distToSeg(s1.x2, s1.y2, s2.x1, s2.y1, s2.x2, s2.y2) <= eps ||
    distToSeg(s2.x1, s2.y1, s1.x1, s1.y1, s1.x2, s1.y2) <= eps ||
    distToSeg(s2.x2, s2.y2, s1.x1, s1.y1, s1.x2, s1.y2) <= eps
  ) {
    return true;
  }
  const d1x = s1.x2 - s1.x1;
  const d1y = s1.y2 - s1.y1;
  const d2x = s2.x2 - s2.x1;
  const d2y = s2.y2 - s2.y1;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return false;
  const qpx = s2.x1 - s1.x1;
  const qpy = s2.y1 - s1.y1;
  const t = (qpx * d2y - qpy * d2x) / denom;
  const u = (qpx * d1y - qpy * d1x) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

// --- Quadratic Curve Geometry (End, Mid, End) ---

export type CurveLikeWall = Pick<
  WallSegment,
  'x1' | 'y1' | 'x2' | 'y2' | 'mx' | 'my'
>;

export function isWallCurved(w: CurveLikeWall): boolean {
  if (
    typeof w.mx !== 'number' ||
    typeof w.my !== 'number' ||
    !Number.isFinite(w.mx) ||
    !Number.isFinite(w.my)
  ) {
    return false;
  }
  const chordMidX = (w.x1 + w.x2) / 2;
  const chordMidY = (w.y1 + w.y2) / 2;
  return Math.hypot(w.mx - chordMidX, w.my - chordMidY) > 0.5;
}

export function getWallMidHandle(w: CurveLikeWall): Point {
  if (isWallCurved(w)) {
    return { x: w.mx!, y: w.my! };
  }
  return { x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2 };
}

export function getWallControlPoint(w: CurveLikeWall): Point {
  const m = getWallMidHandle(w);
  return {
    x: 2 * m.x - 0.5 * (w.x1 + w.x2),
    y: 2 * m.y - 0.5 * (w.y1 + w.y2),
  };
}

export function evalWallPoint(w: CurveLikeWall, t: number): Point {
  if (!isWallCurved(w)) {
    return {
      x: w.x1 + (w.x2 - w.x1) * t,
      y: w.y1 + (w.y2 - w.y1) * t,
    };
  }
  const cp = getWallControlPoint(w);
  const u = 1 - t;
  return {
    x: u * u * w.x1 + 2 * u * t * cp.x + t * t * w.x2,
    y: u * u * w.y1 + 2 * u * t * cp.y + t * t * w.y2,
  };
}

export function getWallSegments(w: CurveLikeWall): Segment[] {
  if (!isWallCurved(w)) {
    return [{ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 }];
  }
  const chord = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
  const sagitta = Math.hypot(
    w.mx! - (w.x1 + w.x2) / 2,
    w.my! - (w.y1 + w.y2) / 2
  );
  const rawSteps = Math.max(
    8,
    Math.min(24, Math.ceil((chord + sagitta * 2.5) / 22))
  );
  const steps = rawSteps % 2 === 0 ? rawSteps : rawSteps + 1;

  const segs: Segment[] = [];
  let prev = { x: w.x1, y: w.y1 };
  for (let i = 1; i <= steps; i++) {
    const next = i === steps ? { x: w.x2, y: w.y2 } : evalWallPoint(w, i / steps);
    segs.push({ x1: prev.x, y1: prev.y, x2: next.x, y2: next.y });
    prev = next;
  }
  return segs;
}

export function distToWall(px: number, py: number, w: CurveLikeWall): number {
  const segs = getWallSegments(w);
  let best = Infinity;
  for (const s of segs) {
    const d = distToSeg(px, py, s.x1, s.y1, s.x2, s.y2);
    if (d < best) best = d;
  }
  return best;
}

export function projectPointOnWall(
  px: number,
  py: number,
  w: CurveLikeWall
): { x: number; y: number; t: number; dist: number } {
  const segs = getWallSegments(w);
  if (segs.length === 1) {
    return projOnSeg(px, py, segs[0].x1, segs[0].y1, segs[0].x2, segs[0].y2);
  }
  let best = { x: w.x1, y: w.y1, t: 0, dist: Infinity };
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const p = projOnSeg(px, py, segs[i].x1, segs[i].y1, segs[i].x2, segs[i].y2);
    if (p.dist < best.dist) {
      best = {
        x: p.x,
        y: p.y,
        t: (i + p.t) / n,
        dist: p.dist,
      };
    }
  }
  return best;
}

export function sliceWallParametric(
  w: CurveLikeWall,
  tStart: number,
  tEnd: number
): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mx: number | null;
  my: number | null;
} {
  const p1 = evalWallPoint(w, tStart);
  const p2 = evalWallPoint(w, tEnd);
  if (!isWallCurved(w)) {
    return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx: null, my: null };
  }
  const pm = evalWallPoint(w, (tStart + tEnd) / 2);
  const chordMidX = (p1.x + p2.x) / 2;
  const chordMidY = (p1.y + p2.y) / 2;
  const curved = Math.hypot(pm.x - chordMidX, pm.y - chordMidY) > 0.5;
  return {
    x1: p1.x,
    y1: p1.y,
    x2: p2.x,
    y2: p2.y,
    mx: curved ? pm.x : null,
    my: curved ? pm.y : null,
  };
}

// --- Wall Snapping & Shape Builders ---

export interface WallSnapResult {
  x: number;
  y: number;
  snapped: boolean;
  kind: 'endpoint' | 'segment' | null;
  wallId: number | null;
}

export function constrainLineAngle(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): Point {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: x2, y: y2 };
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return {
    x: x1 + Math.cos(angle) * len,
    y: y1 + Math.sin(angle) * len,
  };
}

export function snapPointToWalls(
  wx: number,
  wy: number,
  options?: {
    excludeIds?: Set<number>;
    extraPoints?: Point[];
    forceSnap?: boolean;
  }
): WallSnapResult {
  const enabled = options?.forceSnap ? true : los.wallSnap !== false;
  if (!enabled) {
    return { x: wx, y: wy, snapped: false, kind: null, wallId: null };
  }

  const endpointRadius = 14 / camera.zoom;
  const segmentRadius = 11 / camera.zoom;
  const exclude = options?.excludeIds;

  let bestEpDist = endpointRadius;
  let bestEp: { x: number; y: number; wallId: number | null } | null = null;

  if (options?.extraPoints) {
    for (const pt of options.extraPoints) {
      const d = Math.hypot(wx - pt.x, wy - pt.y);
      if (d <= bestEpDist) {
        bestEpDist = d;
        bestEp = { x: pt.x, y: pt.y, wallId: null };
      }
    }
  }

  for (const w of walls) {
    if (w.type !== 'wall') continue;
    if (exclude?.has(w.id)) continue;

    const d1 = Math.hypot(wx - w.x1, wy - w.y1);
    if (d1 <= bestEpDist) {
      bestEpDist = d1;
      bestEp = { x: w.x1, y: w.y1, wallId: w.id };
    }
    const d2 = Math.hypot(wx - w.x2, wy - w.y2);
    if (d2 <= bestEpDist) {
      bestEpDist = d2;
      bestEp = { x: w.x2, y: w.y2, wallId: w.id };
    }
  }

  if (bestEp) {
    return {
      x: bestEp.x,
      y: bestEp.y,
      snapped: true,
      kind: 'endpoint',
      wallId: bestEp.wallId,
    };
  }

  let bestSegDist = segmentRadius;
  let bestSeg: { x: number; y: number; wallId: number } | null = null;
  for (const w of walls) {
    if (w.type !== 'wall') continue;
    if (exclude?.has(w.id)) continue;
    const proj = projectPointOnWall(wx, wy, w);
    if (proj.dist <= bestSegDist) {
      bestSegDist = proj.dist;
      bestSeg = { x: proj.x, y: proj.y, wallId: w.id };
    }
  }

  if (bestSeg) {
    return {
      x: bestSeg.x,
      y: bestSeg.y,
      snapped: true,
      kind: 'segment',
      wallId: bestSeg.wallId,
    };
  }

  return { x: wx, y: wy, snapped: false, kind: null, wallId: null };
}

export function snapWallTranslation(
  snapshots: WallSegment[],
  rawDx: number,
  rawDy: number
): {
  dx: number;
  dy: number;
  indicator: WallSnapIndicator | null;
} {
  if (los.wallSnap === false || snapshots.length === 0) {
    return { dx: rawDx, dy: rawDy, indicator: null };
  }
  const hasAnyWall = snapshots.some((s) => s.type === 'wall');
  if (!hasAnyWall) {
    return { dx: rawDx, dy: rawDy, indicator: null };
  }

  const excludeIds = new Set(snapshots.map((s) => s.id));
  const seenVertices = new Set<string>();
  const vertices: Point[] = [];
  for (const s of snapshots) {
    if (s.type !== 'wall') continue;
    for (const [vx, vy] of [
      [s.x1, s.y1],
      [s.x2, s.y2],
    ]) {
      const key = `${Math.round(vx * 10)},${Math.round(vy * 10)}`;
      if (!seenVertices.has(key)) {
        seenVertices.add(key);
        vertices.push({ x: vx, y: vy });
      }
    }
  }

  let bestDist = Infinity;
  let bestAdjust: {
    dx: number;
    dy: number;
    indicator: WallSnapIndicator;
  } | null = null;

  for (const v of vertices) {
    const tx = v.x + rawDx;
    const ty = v.y + rawDy;
    const snap = snapPointToWalls(tx, ty, { excludeIds });
    if (snap.snapped && snap.kind) {
      const d = Math.hypot(snap.x - tx, snap.y - ty);
      if (d < bestDist) {
        bestDist = d;
        bestAdjust = {
          dx: rawDx + (snap.x - tx),
          dy: rawDy + (snap.y - ty),
          indicator: { x: snap.x, y: snap.y, kind: snap.kind },
        };
      }
    }
  }

  return bestAdjust ?? { dx: rawDx, dy: rawDy, indicator: null };
}

export interface NewWallSpec {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mx: number | null;
  my: number | null;
}

export function resolveConstrainedBoxCorners(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  shiftSquare: boolean
): { x1: number; y1: number; x2: number; y2: number } {
  let ex = x2;
  let ey = y2;
  if (shiftSquare) {
    const dx = ex - x1;
    const dy = ey - y1;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    ex = x1 + Math.sign(dx || 1) * side;
    ey = y1 + Math.sign(dy || 1) * side;
  }
  return { x1, y1, x2: ex, y2: ey };
}

export function buildRectWallSpecs(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): NewWallSpec[] {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  if (right - left < 6 || bottom - top < 6) return [];
  return [
    { x1: left, y1: top, x2: right, y2: top, mx: null, my: null },
    { x1: right, y1: top, x2: right, y2: bottom, mx: null, my: null },
    { x1: right, y1: bottom, x2: left, y2: bottom, mx: null, my: null },
    { x1: left, y1: bottom, x2: left, y2: top, mx: null, my: null },
  ];
}

export function buildEllipseWallSpecs(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): NewWallSpec[] {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const rx = (right - left) / 2;
  const ry = (bottom - top) / 2;
  if (rx < 4 || ry < 4) return [];
  const cx = left + rx;
  const cy = top + ry;
  const k = Math.SQRT1_2; // cos(45°) = sin(45°)

  const pTop = { x: cx, y: cy - ry };
  const pRight = { x: cx + rx, y: cy };
  const pBottom = { x: cx, y: cy + ry };
  const pLeft = { x: cx - rx, y: cy };

  return [
    {
      x1: pTop.x,
      y1: pTop.y,
      x2: pRight.x,
      y2: pRight.y,
      mx: cx + rx * k,
      my: cy - ry * k,
    },
    {
      x1: pRight.x,
      y1: pRight.y,
      x2: pBottom.x,
      y2: pBottom.y,
      mx: cx + rx * k,
      my: cy + ry * k,
    },
    {
      x1: pBottom.x,
      y1: pBottom.y,
      x2: pLeft.x,
      y2: pLeft.y,
      mx: cx - rx * k,
      my: cy + ry * k,
    },
    {
      x1: pLeft.x,
      y1: pLeft.y,
      x2: pTop.x,
      y2: pTop.y,
      mx: cx - rx * k,
      my: cy - ry * k,
    },
  ];
}

// --- Wall Grouping & Connectivity (Doors Always Separate) ---

export function createWallGroupId(): string {
  return `wg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function isGroupedId(groupId: string | null | undefined): groupId is string {
  return Boolean(groupId && groupId !== 'none');
}

export function areCurveWallsConnected(
  a: CurveLikeWall,
  b: CurveLikeWall,
  eps = 2.5
): boolean {
  const segsA = getWallSegments(a);
  const segsB = getWallSegments(b);
  for (const sa of segsA) {
    for (const sb of segsB) {
      if (segsProperlyOrTouchIntersect(sa, sb, eps)) {
        return true;
      }
    }
  }
  return false;
}

export function areWallsConnected(
  a: WallSegment,
  b: WallSegment,
  eps = 2.5
): boolean {
  if (a.type !== 'wall' || b.type !== 'wall') return false;
  if (a.id === b.id) return true;
  return areCurveWallsConnected(a, b, eps);
}

export function getSelectedWalls(): WallSegment[] {
  if (runtime.selectedWallId === null) return [];
  const primary = walls.find((w) => w.id === runtime.selectedWallId);
  if (!primary) return [];
  if (primary.type === 'wall' && isGroupedId(primary.groupId)) {
    const group = walls.filter(
      (w) => w.type === 'wall' && w.groupId === primary.groupId
    );
    if (group.length > 1) return group;
  }
  return [primary];
}

export function hasTouchingOtherWalls(target: WallSegment): boolean {
  if (target.type !== 'wall') return false;
  return walls.some(
    (other) =>
      other.id !== target.id &&
      other.type === 'wall' &&
      areWallsConnected(target, other)
  );
}

export function normalizeLoadedWallGroups(wallList: WallSegment[]): void {
  // Doors are always separate objects
  for (const w of wallList) {
    if (w.type === 'door') {
      w.groupId = null;
    }
  }

  // Group legacy/uninitialized connected walls (groupId == null) deterministically
  const candidates = wallList.filter(
    (w) => w.type === 'wall' && (w.groupId === undefined || w.groupId === null)
  );
  const visited = new Set<number>();

  for (const start of candidates) {
    if (visited.has(start.id)) continue;
    // Also check if start touches an already-grouped wall
    const touchingGrouped = wallList.find(
      (other) =>
        other.type === 'wall' &&
        isGroupedId(other.groupId) &&
        areWallsConnected(start, other)
    );

    const comp: WallSegment[] = [];
    const queue: WallSegment[] = [start];
    visited.add(start.id);

    let inheritedGroupId: string | null = touchingGrouped?.groupId ?? null;

    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const next of candidates) {
        if (visited.has(next.id)) continue;
        if (areWallsConnected(cur, next)) {
          visited.add(next.id);
          queue.push(next);
        }
      }
      if (!inheritedGroupId) {
        const gNeighbor = wallList.find(
          (other) =>
            other.type === 'wall' &&
            isGroupedId(other.groupId) &&
            areWallsConnected(cur, other)
        );
        if (gNeighbor?.groupId) inheritedGroupId = gNeighbor.groupId;
      }
    }

    if (inheritedGroupId) {
      for (const w of comp) w.groupId = inheritedGroupId;
    } else if (comp.length >= 2) {
      const minId = Math.min(...comp.map((w) => w.id));
      const detId = `wg_auto_${minId}`;
      for (const w of comp) w.groupId = detId;
    }
  }
}

export function prepareGroupForNewWalls(
  specs: CurveLikeWall[],
  preferredGroupId?: string | null
): { groupId: string | null; updatedExisting: WallSegment[] } {
  if (specs.length === 0) {
    return { groupId: null, updatedExisting: [] };
  }

  const directlyTouched = walls.filter(
    (w) =>
      w.type === 'wall' &&
      specs.some((sp) => areCurveWallsConnected(w, sp))
  );

  const touchedGroupIds = new Set<string>();
  for (const w of directlyTouched) {
    if (isGroupedId(w.groupId)) {
      touchedGroupIds.add(w.groupId);
    }
  }

  const affectedMap = new Map<number, WallSegment>();
  for (const w of directlyTouched) {
    affectedMap.set(w.id, w);
  }
  if (touchedGroupIds.size > 0) {
    for (const w of walls) {
      if (w.type === 'wall' && isGroupedId(w.groupId) && touchedGroupIds.has(w.groupId)) {
        affectedMap.set(w.id, w);
      }
    }
  }

  const affectedExisting = Array.from(affectedMap.values());
  const totalConnectedCount = specs.length + affectedExisting.length;

  if (totalConnectedCount <= 1 && !preferredGroupId) {
    return { groupId: null, updatedExisting: [] };
  }

  const firstExistingGrp = affectedExisting.find((w) => isGroupedId(w.groupId))?.groupId;
  const sharedGroupId =
    preferredGroupId || firstExistingGrp || createWallGroupId();

  const updatedExisting: WallSegment[] = [];
  for (const w of affectedExisting) {
    if (w.groupId !== sharedGroupId) {
      w.groupId = sharedGroupId;
      updatedExisting.push(w);
    }
  }

  return { groupId: sharedGroupId, updatedExisting };
}

function splitDisconnectedGroupComponents(
  groupId: string,
  changedById: Map<number, WallSegment>
): void {
  const members = walls.filter(
    (w) => w.type === 'wall' && w.groupId === groupId
  );
  if (members.length === 0) return;
  if (members.length === 1) {
    members[0].groupId = null;
    changedById.set(members[0].id, members[0]);
    return;
  }

  const visited = new Set<number>();
  const components: WallSegment[][] = [];

  for (const m of members) {
    if (visited.has(m.id)) continue;
    const comp: WallSegment[] = [];
    const queue: WallSegment[] = [m];
    visited.add(m.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const other of members) {
        if (visited.has(other.id)) continue;
        if (areWallsConnected(cur, other)) {
          visited.add(other.id);
          queue.push(other);
        }
      }
    }
    components.push(comp);
  }

  if (components.length === 1) {
    // Still a single connected component of size >= 2
    return;
  }

  components.forEach((comp, idx) => {
    const nextGroupId =
      comp.length < 2 ? null : idx === 0 ? groupId : createWallGroupId();
    for (const w of comp) {
      if (w.groupId !== nextGroupId) {
        w.groupId = nextGroupId;
        changedById.set(w.id, w);
      }
    }
  });
}

export function reconcileGroupAfterRemoval(
  removedGroupIds: Iterable<string>
): WallSegment[] {
  const changedById = new Map<number, WallSegment>();
  for (const gid of removedGroupIds) {
    if (!isGroupedId(gid)) continue;
    splitDisconnectedGroupComponents(gid, changedById);
  }
  return Array.from(changedById.values());
}

export function reconcileAfterWallsEdited(
  editedWalls: WallSegment[],
  priorGroupIds?: Iterable<string>
): WallSegment[] {
  const changedById = new Map<number, WallSegment>();
  for (const w of editedWalls) {
    changedById.set(w.id, w);
    if (w.type === 'door' && w.groupId) {
      w.groupId = null;
    }
  }

  // 1. Check if any prior groups split apart (e.g. Alt-detaching an endpoint)
  const groupsToCheck = new Set<string>();
  if (priorGroupIds) {
    for (const g of priorGroupIds) {
      if (isGroupedId(g)) groupsToCheck.add(g);
    }
  }
  for (const w of editedWalls) {
    if (w.type === 'wall' && isGroupedId(w.groupId)) {
      groupsToCheck.add(w.groupId);
    }
  }
  for (const gid of groupsToCheck) {
    splitDisconnectedGroupComponents(gid, changedById);
  }

  // 2. Merge any edited walls that now connect to other walls
  const editedNonDoors = editedWalls.filter((w) => w.type === 'wall');
  for (const ew of editedNonDoors) {
    const touching = walls.filter(
      (other) =>
        other.id !== ew.id &&
        other.type === 'wall' &&
        areWallsConnected(ew, other)
    );
    if (touching.length === 0) continue;

    // Collect full union of ew + touching + all members of their groups
    const unionGroups = new Set<string>();
    if (isGroupedId(ew.groupId)) unionGroups.add(ew.groupId);
    for (const t of touching) {
      if (isGroupedId(t.groupId)) unionGroups.add(t.groupId);
    }

    const unionMembers = new Map<number, WallSegment>();
    unionMembers.set(ew.id, ew);
    for (const t of touching) unionMembers.set(t.id, t);
    if (unionGroups.size > 0) {
      for (const w of walls) {
        if (w.type === 'wall' && isGroupedId(w.groupId) && unionGroups.has(w.groupId)) {
          unionMembers.set(w.id, w);
        }
      }
    }

    const sharedGroupId =
      (isGroupedId(ew.groupId) ? ew.groupId : null) ||
      Array.from(unionGroups)[0] ||
      createWallGroupId();

    for (const member of unionMembers.values()) {
      if (member.groupId !== sharedGroupId) {
        member.groupId = sharedGroupId;
        changedById.set(member.id, member);
      }
    }
  }

  return Array.from(changedById.values());
}

export function ungroupSelectedWalls(): WallSegment[] {
  const sel = getSelectedWalls().filter((w) => w.type === 'wall');
  if (sel.length <= 1) return [];
  for (const w of sel) {
    w.groupId = 'none';
  }
  return sel;
}

export function regroupConnectedForSelectedWall(): WallSegment[] {
  if (runtime.selectedWallId === null) return [];
  const start = walls.find(
    (w) => w.id === runtime.selectedWallId && w.type === 'wall'
  );
  if (!start) return [];

  const visited = new Set<number>([start.id]);
  const comp: WallSegment[] = [];
  const queue: WallSegment[] = [start];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    comp.push(cur);
    for (const other of walls) {
      if (other.type !== 'wall' || visited.has(other.id)) continue;
      if (
        areWallsConnected(cur, other) ||
        (isGroupedId(cur.groupId) && cur.groupId === other.groupId)
      ) {
        visited.add(other.id);
        queue.push(other);
      }
    }
  }

  if (comp.length < 2) return [];
  const existingGrp = comp.find((w) => isGroupedId(w.groupId))?.groupId;
  const nextGroupId = existingGrp || createWallGroupId();
  const changed: WallSegment[] = [];
  for (const w of comp) {
    if (w.groupId !== nextGroupId) {
      w.groupId = nextGroupId;
      changed.push(w);
    }
  }
  return changed;
}

// --- Three-Point Handle (Start, Mid, End) Rendering, Hit-Testing & Dragging ---

export type WallHandlePart = 'start' | 'mid' | 'end';

export interface WallHandleHit {
  wallId: number;
  part: WallHandlePart;
  x: number;
  y: number;
}

export function hitTestWallHandle(
  wx: number,
  wy: number
): WallHandleHit | null {
  if (!isEffectiveGmMapView()) return null;
  const selected = getSelectedWalls();
  if (selected.length === 0) return null;

  const hitR = 12 / camera.zoom;
  let bestDist = hitR;
  let bestHit: WallHandleHit | null = null;

  for (const w of selected) {
    const mid = getWallMidHandle(w);
    const candidates: Array<{ part: WallHandlePart; x: number; y: number }> = [
      { part: 'mid', x: mid.x, y: mid.y },
      { part: 'start', x: w.x1, y: w.y1 },
      { part: 'end', x: w.x2, y: w.y2 },
    ];
    for (const c of candidates) {
      const d = Math.hypot(wx - c.x, wy - c.y);
      if (d <= bestDist) {
        bestDist = d;
        bestHit = { wallId: w.id, part: c.part, x: c.x, y: c.y };
      }
    }
  }

  return bestHit;
}

export function drawWallSelectionOverlay(ctx: CanvasRenderingContext2D): void {
  const selected = getSelectedWalls();
  if (selected.length === 0) return;

  const isGm = isEffectiveGmMapView();
  const invZoom = 1 / camera.zoom;

  ctx.save();
  ctx.lineCap = 'round';

  // Highlight stroke on all selected walls (entire group or single wall/door)
  for (const w of selected) {
    if (w.type === 'door' && w.secret && !w.revealed && !isGm) continue;
    ctx.beginPath();
    ctx.moveTo(w.x1, w.y1);
    if (isWallCurved(w)) {
      const cp = getWallControlPoint(w);
      ctx.quadraticCurveTo(cp.x, cp.y, w.x2, w.y2);
    } else {
      ctx.lineTo(w.x2, w.y2);
    }
    ctx.strokeStyle = 'rgba(255, 224, 102, 0.45)';
    ctx.lineWidth = 10 * invZoom;
    ctx.setLineDash([]);
    ctx.stroke();
  }

  // Only GM sees and drags the 3-point handles (start, mid, end)
  if (!isGm) {
    ctx.restore();
    return;
  }

  const endRadius = 5.5 * invZoom;
  const midSize = 6 * invZoom;
  const drawnEndpoints = new Set<string>();

  for (const w of selected) {
    const mid = getWallMidHandle(w);

    // Subtle bend chord guide if curved
    if (isWallCurved(w)) {
      ctx.beginPath();
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(mid.x, mid.y);
      ctx.lineTo(w.x2, w.y2);
      ctx.strokeStyle = 'rgba(255, 224, 102, 0.45)';
      ctx.lineWidth = 1.25 * invZoom;
      ctx.setLineDash([4 * invZoom, 4 * invZoom]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // End handles (start & end), deduplicated at shared group corners
    for (const [ex, ey] of [
      [w.x1, w.y1],
      [w.x2, w.y2],
    ]) {
      const key = `${Math.round(ex * 4)},${Math.round(ey * 4)}`;
      if (drawnEndpoints.has(key)) continue;
      drawnEndpoints.add(key);

      ctx.beginPath();
      ctx.arc(ex, ey, endRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2 * invZoom;
      ctx.strokeStyle = '#0f172a';
      ctx.stroke();
    }

    // Midpoint bend handle (diamond shape in gold)
    ctx.save();
    ctx.translate(mid.x, mid.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = isWallCurved(w) ? '#38bdf8' : '#ffe066';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.75 * invZoom;
    ctx.fillRect(-midSize / 2, -midSize / 2, midSize, midSize);
    ctx.strokeRect(-midSize / 2, -midSize / 2, midSize, midSize);
    ctx.restore();
  }

  ctx.restore();
}

interface CoupledEndpoint {
  wallId: number;
  which: 'start' | 'end';
  snapshot: WallSegment;
  bendOffsetX: number;
  bendOffsetY: number;
  wasCurved: boolean;
}

export interface WallHandleDragSession {
  pointerId: number;
  primaryWallId: number;
  part: WallHandlePart;
  priorGroupIds: string[];
  coupledEndpoints: CoupledEndpoint[];
}

export function startWallHandleDrag(
  pointerId: number,
  hit: WallHandleHit,
  altKey: boolean
): WallHandleDragSession | null {
  const primary = walls.find((w) => w.id === hit.wallId);
  if (!primary) return null;

  const priorGroupIds: string[] = [];
  if (isGroupedId(primary.groupId)) {
    priorGroupIds.push(primary.groupId);
  }

  if (hit.part === 'mid') {
    return {
      pointerId,
      primaryWallId: primary.id,
      part: 'mid',
      priorGroupIds,
      coupledEndpoints: [],
    };
  }

  const origX = hit.part === 'start' ? primary.x1 : primary.x2;
  const origY = hit.part === 'start' ? primary.y1 : primary.y2;
  const coupled: CoupledEndpoint[] = [];

  const addCoupled = (w: WallSegment, which: 'start' | 'end') => {
    const curved = isWallCurved(w);
    const chordMidX = (w.x1 + w.x2) / 2;
    const chordMidY = (w.y1 + w.y2) / 2;
    coupled.push({
      wallId: w.id,
      which,
      snapshot: { ...w },
      wasCurved: curved,
      bendOffsetX: curved ? w.mx! - chordMidX : 0,
      bendOffsetY: curved ? w.my! - chordMidY : 0,
    });
  };

  if (primary.type === 'wall' && isGroupedId(primary.groupId) && !altKey) {
    const jointEps = 2.5;
    for (const w of walls) {
      if (w.type !== 'wall' || w.groupId !== primary.groupId) continue;
      if (Math.hypot(w.x1 - origX, w.y1 - origY) <= jointEps) {
        addCoupled(w, 'start');
      } else if (Math.hypot(w.x2 - origX, w.y2 - origY) <= jointEps) {
        addCoupled(w, 'end');
      }
    }
  }

  if (coupled.length === 0) {
    addCoupled(primary, hit.part);
  }

  return {
    pointerId,
    primaryWallId: primary.id,
    part: hit.part,
    priorGroupIds,
    coupledEndpoints: coupled,
  };
}

export function updateWallHandleDrag(
  session: WallHandleDragSession,
  wx: number,
  wy: number,
  shiftKey: boolean
): void {
  if (session.part === 'mid') {
    const w = walls.find((seg) => seg.id === session.primaryWallId);
    if (!w) return;

    const chordMidX = (w.x1 + w.x2) / 2;
    const chordMidY = (w.y1 + w.y2) / 2;
    const chordProj = projOnSeg(wx, wy, w.x1, w.y1, w.x2, w.y2);

    // Snap back to straight when dragged onto the line/midpoint
    if (
      Math.hypot(wx - chordMidX, wy - chordMidY) <= 7 / camera.zoom ||
      (!shiftKey &&
        chordProj.dist <= 4 / camera.zoom &&
        chordProj.t >= 0.25 &&
        chordProj.t <= 0.75)
    ) {
      w.mx = null;
      w.my = null;
      runtime.wallSnapPreview = null;
      return;
    }

    let tx = wx;
    let ty = wy;
    if (w.type === 'wall' && los.wallSnap !== false) {
      const snap = snapPointToWalls(tx, ty, {
        excludeIds: new Set([w.id]),
      });
      if (snap.snapped && snap.kind) {
        tx = snap.x;
        ty = snap.y;
        runtime.wallSnapPreview = { x: snap.x, y: snap.y, kind: snap.kind };
      } else {
        runtime.wallSnapPreview = null;
      }
    } else {
      runtime.wallSnapPreview = null;
    }

    w.mx = tx;
    w.my = ty;
    return;
  }

  const primaryEntry = session.coupledEndpoints[0];
  if (!primaryEntry) return;
  const primaryWall = walls.find((seg) => seg.id === primaryEntry.wallId);
  if (!primaryWall) return;

  let tx = wx;
  let ty = wy;

  if (shiftKey && session.coupledEndpoints.length === 1) {
    const fixedX =
      primaryEntry.which === 'start'
        ? primaryEntry.snapshot.x2
        : primaryEntry.snapshot.x1;
    const fixedY =
      primaryEntry.which === 'start'
        ? primaryEntry.snapshot.y2
        : primaryEntry.snapshot.y1;
    const constrained = constrainLineAngle(fixedX, fixedY, tx, ty);
    tx = constrained.x;
    ty = constrained.y;
  }

  const movingIds = new Set(session.coupledEndpoints.map((c) => c.wallId));
  if (primaryWall.type === 'door') {
    const snap = snapPointToWalls(tx, ty, { forceSnap: true });
    if (snap.snapped && snap.kind) {
      tx = snap.x;
      ty = snap.y;
      runtime.wallSnapPreview = { x: snap.x, y: snap.y, kind: snap.kind };
    } else {
      runtime.wallSnapPreview = null;
    }
  } else if (los.wallSnap !== false) {
    const snap = snapPointToWalls(tx, ty, { excludeIds: movingIds });
    if (snap.snapped && snap.kind) {
      tx = snap.x;
      ty = snap.y;
      runtime.wallSnapPreview = { x: snap.x, y: snap.y, kind: snap.kind };
    } else {
      runtime.wallSnapPreview = null;
    }
  } else {
    runtime.wallSnapPreview = null;
  }

  for (const ce of session.coupledEndpoints) {
    const w = walls.find((seg) => seg.id === ce.wallId);
    if (!w) continue;
    const otherX = ce.which === 'start' ? w.x2 : w.x1;
    const otherY = ce.which === 'start' ? w.y2 : w.y1;
    if (Math.hypot(tx - otherX, ty - otherY) < 4) continue;

    if (ce.which === 'start') {
      w.x1 = tx;
      w.y1 = ty;
    } else {
      w.x2 = tx;
      w.y2 = ty;
    }

    if (ce.wasCurved) {
      const nextMidX = (w.x1 + w.x2) / 2;
      const nextMidY = (w.y1 + w.y2) / 2;
      w.mx = nextMidX + ce.bendOffsetX;
      w.my = nextMidY + ce.bendOffsetY;
    }
  }
}

export function finishWallHandleDrag(
  session: WallHandleDragSession
): WallSegment[] {
  runtime.wallSnapPreview = null;
  if (session.part === 'mid') {
    const w = walls.find((seg) => seg.id === session.primaryWallId);
    if (!w) return [];
    return reconcileAfterWallsEdited([w], session.priorGroupIds);
  }

  const moved: WallSegment[] = [];
  for (const ce of session.coupledEndpoints) {
    const w = walls.find((seg) => seg.id === ce.wallId);
    if (w) moved.push(w);
  }
  return reconcileAfterWallsEdited(moved, session.priorGroupIds);
}
