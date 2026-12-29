export type ExpandDirection = 'down' | 'up';

export interface DynamicExpandDirectionInput {
  x: number;
  y: number;
  width: number;
  headerHeight: number;
  rotationDeg?: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface ExpandedWindowPositionInput extends DynamicExpandDirectionInput {
  expandedHeight: number;
  margin?: number;
}

export interface ExpandedWindowPositionResult {
  x: number;
  y: number;
  direction: ExpandDirection;
}

export interface CollapsedWindowPositionInput {
  x: number;
  y: number;
  headerHeight: number;
  expandedHeight: number;
  rotationDeg?: number;
  direction: ExpandDirection;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}

export interface CollapsedWindowPositionResult {
  x: number;
  y: number;
}

/**
 * Determines whether a collapsed floating window bar should expand 'down'
 * (local +Y) or 'up' (local -Y) based on its screen position and rotation.
 *
 * For an unrotated window (0°):
 * - Bar in the upper half of the viewport -> 'down'
 * - Bar in the lower half of the viewport -> 'up'
 *
 * For rotated windows, projects the local +Y expansion vector toward the
 * viewport center so the window always opens into the available screen area.
 */
export function computeDynamicExpandDirection(
  input: DynamicExpandDirectionInput
): ExpandDirection {
  const rad = ((input.rotationDeg ?? 0) * Math.PI) / 180;
  const barCx = input.x + input.width / 2;
  const barCy = input.y + input.headerHeight / 2;

  // Local +Y unit vector in screen coordinates after CSS rotate(rotationDeg)
  const dxDown = -Math.sin(rad);
  const dyDown = Math.cos(rad);

  const toCenterX = input.viewportWidth / 2 - barCx;
  const toCenterY = input.viewportHeight / 2 - barCy;

  const dot = dxDown * toCenterX + dyDown * toCenterY;
  return dot >= 0 ? 'down' : 'up';
}

/**
 * Computes the expanded window position and direction from a collapsed bar,
 * keeping the header bar anchored in place and clamping within the viewport.
 */
export function computeExpandedWindowPosition(
  input: ExpandedWindowPositionInput
): ExpandedWindowPositionResult {
  const margin = input.margin ?? 8;
  const direction = computeDynamicExpandDirection(input);
  const d = Math.max(0, input.expandedHeight - input.headerHeight);
  const localHeaderY = direction === 'up' ? d / 2 : -d / 2;
  const rad = ((input.rotationDeg ?? 0) * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);

  const rawX = input.x + localHeaderY * sin;
  const rawY = input.y - d / 2 - localHeaderY * cos;

  const absSin = Math.abs(sin);
  const absCos = Math.abs(cos);

  let x = Math.round(rawX);
  let y = Math.round(rawY);

  if (absSin < 1e-6) {
    // 0° or 180°: expands vertically, clamp Y to viewport while preserving X
    const maxY = Math.max(margin, input.viewportHeight - margin - input.expandedHeight);
    y = Math.max(margin, Math.min(maxY, y));
  } else if (absCos < 1e-6) {
    // 90° or 270°: expands horizontally, clamp rotated X to viewport while preserving Y
    const visW = input.expandedHeight;
    const cx = rawX + input.width / 2;
    const minCx = margin + visW / 2;
    const maxCx = input.viewportWidth - margin - visW / 2;
    const clampedCx =
      minCx <= maxCx
        ? Math.max(minCx, Math.min(maxCx, cx))
        : input.viewportWidth / 2;
    x = Math.round(clampedCx - input.width / 2);
  } else {
    // Arbitrary rotation: clamp rotated AABB center within viewport
    const visW = absCos * input.width + absSin * input.expandedHeight;
    const visH = absSin * input.width + absCos * input.expandedHeight;
    const cx = rawX + input.width / 2;
    const cy = rawY + input.expandedHeight / 2;
    const minCx = margin + visW / 2;
    const maxCx = input.viewportWidth - margin - visW / 2;
    const minCy = margin + visH / 2;
    const maxCy = input.viewportHeight - margin - visH / 2;
    const clampedCx =
      minCx <= maxCx
        ? Math.max(minCx, Math.min(maxCx, cx))
        : input.viewportWidth / 2;
    const clampedCy =
      minCy <= maxCy
        ? Math.max(minCy, Math.min(maxCy, cy))
        : input.viewportHeight / 2;
    x = Math.round(clampedCx - input.width / 2);
    y = Math.round(clampedCy - input.expandedHeight / 2);
  }

  return { x, y, direction };
}

/**
 * Computes the collapsed bar position from an expanded window so the header
 * stays in place when collapsing back down (or up).
 */
export function computeCollapsedWindowPosition(
  input: CollapsedWindowPositionInput
): CollapsedWindowPositionResult {
  const margin = input.margin ?? 8;
  const d = Math.max(0, input.expandedHeight - input.headerHeight);
  const localHeaderY = input.direction === 'up' ? d / 2 : -d / 2;
  const rad = ((input.rotationDeg ?? 0) * Math.PI) / 180;

  const rawX = input.x - localHeaderY * Math.sin(rad);
  const rawY = input.y + d / 2 + localHeaderY * Math.cos(rad);

  const maxX = Math.max(margin, input.viewportWidth - 120);
  const maxY = Math.max(margin, input.viewportHeight - 48);

  return {
    x: Math.max(margin, Math.min(maxX, Math.round(rawX))),
    y: Math.max(margin, Math.min(maxY, Math.round(rawY))),
  };
}
