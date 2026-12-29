import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDynamicObjectBarPosition,
  computeRotatedAabb,
  overlapArea,
  type PlacementObstacle,
  type ScreenRect,
} from '../src/ui/objectBarPlacement.ts';

const VIEWPORT = { viewportWidth: 1440, viewportHeight: 900 };
const BAR = { barWidth: 460, barHeight: 42 };
const TWO_GRID = { offsetX: 128, offsetY: 128 }; // 2 grid squares at 64px/square

function rectAround(cx: number, cy: number, halfW: number, halfH = halfW): ScreenRect {
  return {
    left: cx - halfW,
    top: cy - halfH,
    right: cx + halfW,
    bottom: cy + halfH,
  };
}

function assertInViewport(rect: ScreenRect, margin = 10): void {
  assert.ok(rect.left >= margin, `left ${rect.left} < ${margin}`);
  assert.ok(rect.top >= margin, `top ${rect.top} < ${margin}`);
  assert.ok(
    rect.right <= VIEWPORT.viewportWidth - margin,
    `right ${rect.right} > ${VIEWPORT.viewportWidth - margin}`
  );
  assert.ok(
    rect.bottom <= VIEWPORT.viewportHeight - margin,
    `bottom ${rect.bottom} > ${VIEWPORT.viewportHeight - margin}`
  );
}

test('Top-right object launches 2 grid squares left AND 2 grid squares below', () => {
  const targetRect = rectAround(1300, 150, 50);
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(targetRect.left - res.rect.right, 128);
  assert.equal(res.rect.top - targetRect.bottom, 128);
});

test('Bottom-right object launches 2 grid squares left AND 2 grid squares above', () => {
  const targetRect = rectAround(1300, 750, 50);
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(targetRect.left - res.rect.right, 128);
  assert.equal(targetRect.top - res.rect.bottom, 128);
});

test('Top-left object launches 2 grid squares right AND 2 grid squares below', () => {
  const targetRect = rectAround(140, 150, 50);
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(res.rect.left - targetRect.right, 128);
  assert.equal(res.rect.top - targetRect.bottom, 128);
});

test('Bottom-left object launches 2 grid squares right AND 2 grid squares above', () => {
  const targetRect = rectAround(140, 750, 50);
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(res.rect.left - targetRect.right, 128);
  assert.equal(targetRect.top - res.rect.bottom, 128);
});

test('Vertical axis mirrors horizontal axis dynamic direction around viewport midpoint', () => {
  const upperMid = rectAround(1300, 380, 32);
  const lowerMid = rectAround(1300, 520, 32);

  const upperRes = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect: upperMid,
  });
  const lowerRes = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect: lowerMid,
  });

  // Both are on the right half -> both launch 2 squares left
  assert.equal(upperMid.left - upperRes.rect.right, 128);
  assert.equal(lowerMid.left - lowerRes.rect.right, 128);
  // Upper half launches 2 squares below; lower half launches 2 squares above
  assert.equal(upperRes.rect.top - upperMid.bottom, 128);
  assert.equal(lowerMid.top - lowerRes.rect.bottom, 128);
});

test('Token in bottom-right corner avoids covering token and its rotate gizmo', () => {
  const targetRect = rectAround(1380, 840, 32);
  const gizmoRect: ScreenRect = {
    left: targetRect.left - 10,
    top: targetRect.top - 36,
    right: targetRect.right + 10,
    bottom: targetRect.bottom + 10,
  };
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
    gizmoRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(overlapArea(res.rect, gizmoRect), 0);
  assert.equal(targetRect.left - res.rect.right, 128);
  assert.equal(targetRect.top - res.rect.bottom, 128);
});

test('Switches quadrant when preferred 2-square diagonal slot is occupied by another token', () => {
  // Right-upper half: preferred slot is 2 sq left & 2 sq below (x: 680..1140, y: 540..582)
  const targetRect = rectAround(1300, 380, 32);
  const blockingToken = rectAround(920, 560, 36);
  const obstacles: PlacementObstacle[] = [{ rect: blockingToken, kind: 'token' }];

  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
    obstacles,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(overlapArea(res.rect, blockingToken), 0);
  // Flips vertical axis cleanly to 2 sq left & 2 sq above
  assert.equal(targetRect.left - res.rect.right, 128);
  assert.equal(targetRect.top - res.rect.bottom, 128);
});

test('Token surrounded by tokens in the 2-square zone escapes cleanly without covering any token', () => {
  const targetRect = rectAround(720, 450, 30);
  const neighbors: ScreenRect[] = [
    // Block all 4 primary 2-square diagonal slots
    rectAround(360, 270, 40),
    rectAround(1080, 270, 40),
    rectAround(360, 630, 40),
    rectAround(1080, 630, 40),
    // Also block immediate neighbors
    rectAround(720, 520, 30),
    rectAround(720, 380, 30),
  ];
  const obstacles: PlacementObstacle[] = neighbors.map((rect) => ({
    rect,
    kind: 'token',
  }));

  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
    obstacles,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  for (const n of neighbors) {
    assert.equal(
      overlapArea(res.rect, n),
      0,
      'bar should not cover any surrounding token'
    );
  }
});

test('Avoids nearby placed map objects when selecting a token', () => {
  const targetRect = rectAround(1260, 200, 32);
  // Place a chest right in the preferred (-2 sq X, +2 sq Y) bar slot
  const chestObject = rectAround(900, 380, 50, 40);
  const obstacles: PlacementObstacle[] = [{ rect: chestObject, kind: 'object' }];

  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
    obstacles,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(overlapArea(res.rect, chestObject), 0);
});

test('Rotated 90-degree object bar stays fully within viewport and clear of target', () => {
  const targetRect = rectAround(1360, 650, 32);
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    barRotationDeg: 90,
    targetRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.ok(res.rect.right - res.rect.left < 50);
  assert.ok(res.rect.bottom - res.rect.top > 400);
});

test('Partially off-screen object on the right places bar inside viewport to its left', () => {
  const targetRect: ScreenRect = {
    left: 1360,
    top: 380,
    right: 1520,
    bottom: 520,
  };
  const res = computeDynamicObjectBarPosition({
    ...VIEWPORT,
    ...BAR,
    ...TWO_GRID,
    targetRect,
  });

  assertInViewport(res.rect);
  assert.equal(overlapArea(res.rect, targetRect), 0);
  assert.equal(targetRect.left - res.rect.right, 128);
});

test('computeRotatedAabb swaps width and height at 90 degrees', () => {
  const box = computeRotatedAabb(100, 200, 120, 40, Math.PI / 2);
  assert.ok(Math.abs(box.right - box.left - 40) < 1e-6);
  assert.ok(Math.abs(box.bottom - box.top - 120) < 1e-6);
});
