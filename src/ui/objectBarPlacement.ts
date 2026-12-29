export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type PlacementObstacleKind = 'token' | 'object' | 'light' | 'ui';

export interface PlacementObstacle {
  rect: ScreenRect;
  kind: PlacementObstacleKind;
  weight?: number;
}

export interface ObjectBarPlacementInput {
  /** Core screen-space bounding box of the selected token or object */
  targetRect: ScreenRect;
  /** Optional expanded screen-space bounding box covering selection gizmo/handles */
  gizmoRect?: ScreenRect | null;
  /** Unrotated DOM width of the object bar in CSS px */
  barWidth: number;
  /** Unrotated DOM height of the object bar in CSS px */
  barHeight: number;
  /** Current CSS rotation of the bar in degrees (default 0) */
  barRotationDeg?: number;
  /** Viewport width in CSS px */
  viewportWidth: number;
  /** Viewport height in CSS px */
  viewportHeight: number;
  /** Minimum margin from viewport edges in CSS px (default 10) */
  viewportMargin?: number;
  /** Minimum emergency breathing gap between target/gizmo and bar in CSS px (default 16) */
  gap?: number;
  /** Desired horizontal offset from target edge in CSS px (e.g. 2 grid squares; defaults to gap) */
  offsetX?: number;
  /** Desired vertical offset from target edge in CSS px (e.g. 2 grid squares; defaults to gap) */
  offsetY?: number;
  /** Other visible tokens, objects, lights, and UI panels to avoid covering */
  obstacles?: PlacementObstacle[];
}

export interface ObjectBarPlacementResult {
  /** Unrotated CSS left coordinate (barWin.state.x) */
  x: number;
  /** Unrotated CSS top coordinate (barWin.state.y) */
  y: number;
  /** Resulting visual screen-space bounding box of the bar */
  rect: ScreenRect;
}

export function rectArea(r: ScreenRect): number {
  const w = Math.max(0, r.right - r.left);
  const h = Math.max(0, r.bottom - r.top);
  return w * h;
}

export function overlapArea(a: ScreenRect, b: ScreenRect): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  if (w <= 0) return 0;
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (h <= 0) return 0;
  return w * h;
}

export function rectContains(outer: ScreenRect, inner: ScreenRect): boolean {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.right >= inner.right &&
    outer.bottom >= inner.bottom
  );
}

export function computeRotatedAabb(
  cx: number,
  cy: number,
  width: number,
  height: number,
  rotationRad: number
): ScreenRect {
  const cos = Math.abs(Math.cos(rotationRad));
  const sin = Math.abs(Math.sin(rotationRad));
  const halfW = (cos * width + sin * height) / 2;
  const halfH = (sin * width + cos * height) / 2;
  return {
    left: cx - halfW,
    top: cy - halfH,
    right: cx + halfW,
    bottom: cy + halfH,
  };
}

function intersectRect(a: ScreenRect, b: ScreenRect): ScreenRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom };
}

function obstaclePenalty(barRect: ScreenRect, obs: PlacementObstacle): number {
  const area = overlapArea(barRect, obs.rect);
  if (area <= 0) return 0;

  const obsArea = Math.max(1, rectArea(obs.rect));
  const coverage = Math.min(1, area / obsArea);
  const scale = obs.weight ?? 1;

  switch (obs.kind) {
    case 'token':
      return scale * (14_000 * (0.35 + 0.65 * coverage) + area * 1.5);
    case 'object':
      return scale * (11_000 * (0.35 + 0.65 * coverage) + area * 1.0);
    case 'light':
      return scale * (5_500 * (0.35 + 0.65 * coverage) + area * 0.75);
    case 'ui':
      return scale * (2_200 * (0.25 + 0.75 * coverage) + area * 0.25);
  }
}

interface RawCandidate {
  rawLeft: number;
  rawTop: number;
}

export function computeDynamicObjectBarPosition(
  input: ObjectBarPlacementInput
): ObjectBarPlacementResult {
  const margin = input.viewportMargin ?? 10;
  const gap = input.gap ?? 16;
  const vw = Math.max(1, input.viewportWidth);
  const vh = Math.max(1, input.viewportHeight);
  const barW = Math.max(1, input.barWidth);
  const barH = Math.max(1, input.barHeight);
  const rotRad = ((input.barRotationDeg ?? 0) * Math.PI) / 180;

  const desiredOffsetX = Math.max(gap, input.offsetX ?? gap);
  const desiredOffsetY = Math.max(gap, input.offsetY ?? gap);

  const cos = Math.abs(Math.cos(rotRad));
  const sin = Math.abs(Math.sin(rotRad));
  const visW = Math.max(1, cos * barW + sin * barH);
  const visH = Math.max(1, sin * barW + cos * barH);

  const minLeft = margin;
  const maxLeft = Math.max(margin, vw - margin - visW);
  const minTop = margin;
  const maxTop = Math.max(margin, vh - margin - visH);

  const viewportRect: ScreenRect = { left: 0, top: 0, right: vw, bottom: vh };
  const targetRect = input.targetRect;
  const visibleTarget =
    intersectRect(targetRect, viewportRect) ?? {
      left: Math.max(0, Math.min(vw, targetRect.left)),
      top: Math.max(0, Math.min(vh, targetRect.top)),
      right: Math.max(0, Math.min(vw, targetRect.right)),
      bottom: Math.max(0, Math.min(vh, targetRect.bottom)),
    };

  const gizmoRect = input.gizmoRect ?? null;
  const visibleGizmo = gizmoRect
    ? intersectRect(gizmoRect, viewportRect) ?? visibleTarget
    : visibleTarget;

  const t = visibleTarget;
  const g = visibleGizmo;
  const tcx = (t.left + t.right) / 2;
  const tcy = (t.top + t.bottom) / 2;

  // Symmetric dynamic launch directions on both horizontal and vertical axes:
  // Right half -> launch left (-1); Left half -> launch right (+1)
  // Bottom half -> launch above (-1); Top half -> launch below (+1)
  const normX = Math.max(0, Math.min(1, tcx / vw));
  const normY = Math.max(0, Math.min(1, tcy / vh));
  const preferredDirX: -1 | 1 = normX >= 0.5 ? -1 : 1;
  const preferredDirY: -1 | 1 = normY >= 0.5 ? -1 : 1;

  const rawCandidates: RawCandidate[] = [];

  const pushOffsetRing = (box: ScreenRect, ox: number, oy: number) => {
    const leftX = box.left - ox - visW;
    const rightX = box.right + ox;
    const aboveY = box.top - oy - visH;
    const belowY = box.bottom + oy;

    // 4 primary diagonal offset slots (±ox, ±oy)
    rawCandidates.push(
      { rawLeft: leftX, rawTop: aboveY },
      { rawLeft: rightX, rawTop: aboveY },
      { rawLeft: leftX, rawTop: belowY },
      { rawLeft: rightX, rawTop: belowY }
    );

    // Horizontal alignments at ±oy (fallback when diagonal X is blocked or clipped)
    const xSlots = [
      tcx - visW / 2,
      t.left,
      t.right - visW,
      t.left - visW * 0.5,
      t.right - visW * 0.5,
    ];
    for (const x of xSlots) {
      rawCandidates.push(
        { rawLeft: x, rawTop: aboveY },
        { rawLeft: x, rawTop: belowY }
      );
    }

    // Vertical alignments at ±ox (fallback when diagonal Y is blocked or clipped)
    const ySlots = [
      tcy - visH / 2,
      t.top,
      t.bottom - visH,
    ];
    for (const y of ySlots) {
      rawCandidates.push(
        { rawLeft: leftX, rawTop: y },
        { rawLeft: rightX, rawTop: y }
      );
    }
  };

  // Primary ring at the requested 2-grid-square horizontal & vertical offset
  pushOffsetRing(t, desiredOffsetX, desiredOffsetY);

  // Gizmo-cleared ring if gizmo extends past desired offset (e.g. when zoomed far out)
  if (
    g.left < t.left - 1 ||
    g.top < t.top - 1 ||
    g.right > t.right + 1 ||
    g.bottom > t.bottom + 1
  ) {
    pushOffsetRing(g, desiredOffsetX, desiredOffsetY);
    if (desiredOffsetX <= gap * 2 || desiredOffsetY <= gap * 2) {
      pushOffsetRing(g, gap, gap);
    }
  }

  // Stepped outward escape rings to dodge token/object clusters near the primary launch slots
  const stepUnitX = Math.max(36, Math.round(desiredOffsetX * 0.5));
  const stepUnitY = Math.max(36, Math.round(desiredOffsetY * 0.5));
  for (const mult of [1, 2, 3, 4]) {
    const ox = desiredOffsetX + stepUnitX * mult;
    const oy = desiredOffsetY + stepUnitY * mult;

    // Stepped diagonals (both axes outward, plus single-axis outward while keeping other at desired offset)
    const leftOuter = t.left - ox - visW;
    const rightOuter = t.right + ox;
    const aboveOuter = t.top - oy - visH;
    const belowOuter = t.bottom + oy;
    const leftBase = t.left - desiredOffsetX - visW;
    const rightBase = t.right + desiredOffsetX;
    const aboveBase = t.top - desiredOffsetY - visH;
    const belowBase = t.bottom + desiredOffsetY;

    rawCandidates.push(
      // Outward on both axes
      { rawLeft: leftOuter, rawTop: aboveOuter },
      { rawLeft: rightOuter, rawTop: aboveOuter },
      { rawLeft: leftOuter, rawTop: belowOuter },
      { rawLeft: rightOuter, rawTop: belowOuter },
      // Outward on X, keep desired Y
      { rawLeft: leftOuter, rawTop: aboveBase },
      { rawLeft: rightOuter, rawTop: aboveBase },
      { rawLeft: leftOuter, rawTop: belowBase },
      { rawLeft: rightOuter, rawTop: belowBase },
      // Outward on Y, keep desired X
      { rawLeft: leftBase, rawTop: aboveOuter },
      { rawLeft: rightBase, rawTop: aboveOuter },
      { rawLeft: leftBase, rawTop: belowOuter },
      { rawLeft: rightBase, rawTop: belowOuter },
      // Cardinal stepped escapes
      { rawLeft: tcx - visW / 2, rawTop: aboveOuter },
      { rawLeft: tcx - visW / 2, rawTop: belowOuter },
      { rawLeft: leftOuter, rawTop: tcy - visH / 2 },
      { rawLeft: rightOuter, rawTop: tcy - visH / 2 }
    );
  }

  // Emergency closer ring (used only if viewport/object size prevents fitting at full desired offset)
  if (desiredOffsetX > gap || desiredOffsetY > gap) {
    const midX = Math.max(gap, Math.round(desiredOffsetX * 0.5));
    const midY = Math.max(gap, Math.round(desiredOffsetY * 0.5));
    pushOffsetRing(g, midX, midY);
    pushOffsetRing(g, gap, gap);
  }

  // Filter obstacles to those intersecting the viewport
  const obstacles = (input.obstacles ?? []).filter(
    (obs) => overlapArea(obs.rect, viewportRect) > 0
  );

  // Deduplicate clamped candidate rectangles, keeping lowest clampShift per unique slot
  interface ClampedCandidate {
    left: number;
    top: number;
    clampShift: number;
  }

  const deduped = new Map<string, ClampedCandidate>();
  for (const c of rawCandidates) {
    const left = Math.max(minLeft, Math.min(maxLeft, Math.round(c.rawLeft)));
    const top = Math.max(minTop, Math.min(maxTop, Math.round(c.rawTop)));
    const clampShift =
      Math.abs(left - c.rawLeft) + Math.abs(top - c.rawTop);
    const key = `${left},${top}`;
    const existing = deduped.get(key);
    if (!existing || clampShift < existing.clampShift) {
      deduped.set(key, { left, top, clampShift });
    }
  }

  let bestScore = Infinity;
  const fallbackLeft = Math.max(
    minLeft,
    Math.min(
      maxLeft,
      Math.round(
        preferredDirX < 0
          ? t.left - desiredOffsetX - visW
          : t.right + desiredOffsetX
      )
    )
  );
  const fallbackTop = Math.max(
    minTop,
    Math.min(
      maxTop,
      Math.round(
        preferredDirY < 0
          ? t.top - desiredOffsetY - visH
          : t.bottom + desiredOffsetY
      )
    )
  );
  let bestRect: ScreenRect = {
    left: fallbackLeft,
    top: fallbackTop,
    right: fallbackLeft + visW,
    bottom: fallbackTop + visH,
  };

  // Directional strength scales symmetrically from 1.0 at screen center to 2.0 at screen edges
  const strengthX = 1 + Math.abs(normX - 0.5) * 2;
  const strengthY = 1 + Math.abs(normY - 0.5) * 2;

  for (const cand of deduped.values()) {
    const barRect: ScreenRect = {
      left: cand.left,
      top: cand.top,
      right: cand.left + visW,
      bottom: cand.top + visH,
    };

    let score = 0;

    // 1. Absolute priority: never cover the selected target
    const tOverlap = overlapArea(barRect, targetRect);
    if (tOverlap > 0) {
      score += 1_000_000 + tOverlap * 100;
    }

    // 2. Strongly avoid covering the selected target's gizmo handles (rotate/resize)
    if (gizmoRect) {
      const gOverlap = overlapArea(barRect, gizmoRect);
      if (gOverlap > 0) {
        score += 80_000 + gOverlap * 20;
      }
    }

    // 3. Avoid covering other tokens, map objects, lights, and UI panels
    for (const obs of obstacles) {
      score += obstaclePenalty(barRect, obs);
    }

    // 4. Symmetric horizontal & vertical offset scoring relative to desired 2-grid-square offset
    let sepX = 0;
    let sideX: -1 | 0 | 1 = 0;
    if (barRect.right <= t.left) {
      sepX = t.left - barRect.right;
      sideX = -1;
    } else if (barRect.left >= t.right) {
      sepX = barRect.left - t.right;
      sideX = 1;
    }

    let sepY = 0;
    let sideY: -1 | 0 | 1 = 0;
    if (barRect.bottom <= t.top) {
      sepY = t.top - barRect.bottom;
      sideY = -1;
    } else if (barRect.top >= t.bottom) {
      sepY = barRect.top - t.bottom;
      sideY = 1;
    }

    const barCx = (barRect.left + barRect.right) / 2;
    const barCy = (barRect.top + barRect.bottom) / 2;

    const devX =
      sideX === 0
        ? desiredOffsetX + Math.abs(barCx - tcx) * 0.15
        : Math.abs(sepX - desiredOffsetX);
    const devY =
      sideY === 0
        ? desiredOffsetY + Math.abs(barCy - tcy) * 0.15
        : Math.abs(sepY - desiredOffsetY);

    const tooCloseX = sepX < desiredOffsetX ? (desiredOffsetX - sepX) * 2.5 : 0;
    const tooCloseY = sepY < desiredOffsetY ? (desiredOffsetY - sepY) * 2.5 : 0;

    score +=
      (devX + devY) * 3.0 +
      tooCloseX +
      tooCloseY +
      cand.clampShift * 0.5;

    // 5. Identical dynamic screen-position directional preference on both horizontal and vertical axes
    let sideBias = 0;
    if (sideX === preferredDirX) {
      sideBias -= 25 * strengthX;
    } else if (sideX === -preferredDirX) {
      sideBias += 35 * strengthX;
    }

    if (sideY === preferredDirY) {
      sideBias -= 25 * strengthY;
    } else if (sideY === -preferredDirY) {
      sideBias += 35 * strengthY;
    }

    score += sideBias;

    if (score < bestScore) {
      bestScore = score;
      bestRect = barRect;
    }
  }

  const x = Math.round(bestRect.left + (visW - barW) / 2);
  const y = Math.round(bestRect.top + (visH - barH) / 2);

  return { x, y, rect: bestRect };
}
