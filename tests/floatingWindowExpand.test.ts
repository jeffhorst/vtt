import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCollapsedWindowPosition,
  computeDynamicExpandDirection,
  computeExpandedWindowPosition,
} from '../src/ui/floatingWindowExpand.ts';

const VIEWPORT = { viewportWidth: 1440, viewportHeight: 900 };
const SHEET = { width: 920, headerHeight: 40, expandedHeight: 640 };

test('Bar near top of screen expands downward keeping header anchored', () => {
  const dir = computeDynamicExpandDirection({
    ...VIEWPORT,
    x: 100,
    y: 40,
    width: SHEET.width,
    headerHeight: SHEET.headerHeight,
  });
  assert.equal(dir, 'down');

  const expanded = computeExpandedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: 100,
    y: 40,
  });
  assert.equal(expanded.direction, 'down');
  assert.equal(expanded.x, 100);
  assert.equal(expanded.y, 40);

  const collapsed = computeCollapsedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: expanded.x,
    y: expanded.y,
    direction: expanded.direction,
  });
  assert.equal(collapsed.x, 100);
  assert.equal(collapsed.y, 40);
});

test('Bar near bottom of screen expands upward keeping header anchored at bottom', () => {
  const barY = 820; // bottom edge = 860
  const dir = computeDynamicExpandDirection({
    ...VIEWPORT,
    x: 100,
    y: barY,
    width: SHEET.width,
    headerHeight: SHEET.headerHeight,
  });
  assert.equal(dir, 'up');

  const expanded = computeExpandedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: 100,
    y: barY,
  });
  assert.equal(expanded.direction, 'up');
  assert.equal(expanded.x, 100);
  // Bottom edge stays at barY + headerHeight = 860 -> top = 860 - 640 = 220
  assert.equal(expanded.y, 220);
  assert.equal(expanded.y + SHEET.expandedHeight, barY + SHEET.headerHeight);

  // Collapsing returns the bar to the exact same bottom position
  const collapsed = computeCollapsedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: expanded.x,
    y: expanded.y,
    direction: expanded.direction,
  });
  assert.equal(collapsed.x, 100);
  assert.equal(collapsed.y, barY);
});

test('Expanding up near middle clamps top to viewport margin without going off-screen', () => {
  const barY = 480; // center = 500 > 450 (lower half), bottom = 520, 520 - 640 = -120 -> clamped to 8
  const expanded = computeExpandedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: 100,
    y: barY,
  });
  assert.equal(expanded.direction, 'up');
  assert.equal(expanded.y, 8);
});

test('Expanding down near middle clamps bottom to viewport margin', () => {
  const barY = 380; // center = 400 < 450 (upper half), 380 + 640 = 1020 > 892 -> clamped to 252
  const expanded = computeExpandedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: 100,
    y: barY,
  });
  assert.equal(expanded.direction, 'down');
  assert.equal(expanded.y, VIEWPORT.viewportHeight - 8 - SHEET.expandedHeight);
});

test('Rotated 180° bar near bottom expands visually upward (local down) and collapses back', () => {
  const barY = 820;
  const expanded = computeExpandedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: 100,
    y: barY,
    rotationDeg: 180,
  });
  // At 180°, local +Y ('down') points visually upward toward screen center
  assert.equal(expanded.direction, 'down');
  assert.equal(expanded.x, 100);
  assert.equal(expanded.y, 220);

  const collapsed = computeCollapsedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: expanded.x,
    y: expanded.y,
    rotationDeg: 180,
    direction: expanded.direction,
  });
  assert.equal(collapsed.x, 100);
  assert.equal(collapsed.y, barY);
});

test('Rotated 180° bar near top expands visually downward (local up) and collapses back', () => {
  const barY = 40;
  const expanded = computeExpandedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: 100,
    y: barY,
    rotationDeg: 180,
  });
  // At 180°, local -Y ('up') points visually downward toward screen center
  assert.equal(expanded.direction, 'up');
  assert.equal(expanded.x, 100);
  assert.equal(expanded.y, 40);

  const collapsed = computeCollapsedWindowPosition({
    ...VIEWPORT,
    ...SHEET,
    x: expanded.x,
    y: expanded.y,
    rotationDeg: 180,
    direction: expanded.direction,
  });
  assert.equal(collapsed.x, 100);
  assert.equal(collapsed.y, barY);
});
