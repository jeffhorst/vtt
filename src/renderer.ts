import {
  isAutomationOverlayTemporarilyHidden,
  isAutomationRevealedToPlayers,
  isAutomationVisibleOnCanvas,
  renderActiveVfxToCtx,
  resolveAutomationOrigin,
} from './automations/automationEngine';
import { computeAutoCenter, drawCircularAvatar } from './avatarCenter';
import {
  computeVisibilityPolygon,
  getSpellTemplateCells,
  getTemplateVisibilityPolygon,
  getTokensInSpellTemplate,
  pathfinderDistanceFt,
  pointInPolygon,
  resolveLightPosition,
  resolveTemplateOrigin,
  snapToGridCenter,
  snapToGridIntersection,
} from './geometry';
import { renderPaintObjectsToCtx } from './paint/paintEngine';
import { drawMapObjects, setMapObjectRedrawCallback } from './mapObjects';
import {
  activeDrags,
  activePings,
  activeRulers,
  automations,
  camera,
  canControlToken,
  cellToWorldCenter,
  fog,
  fogCanvas,
  fogCtx,
  getActiveMapSource,
  getTokenRadius,
  grid,
  hasPlayerVision,
  isEffectiveGmMapView,
  lightMaskCanvas,
  lightMaskCtx,
  lighting,
  lights,
  los,
  losMaskCanvas,
  losMaskCtx,
  mapBufferCanvas,
  paintCanvas,
  paintPreviewCanvas,
  paintState,
  resolveTokenVision,
  rulesConfig,
  runtime,
  spellTemplates,
  tokens,
  walls,
  worldToCell,
  type ResolvedTokenVision,
} from './state';
import { drawSelectionGizmo } from './transformGizmo';
import type {
  AmbientLightLevel,
  AmbientZone,
  Bounds,
  LightSource,
  Point,
  SpellTemplate,
  Segment,
  Token,
  VisibilityHit,
  WallSegment,
} from './types';
import {
  buildEllipseWallSpecs,
  buildRectWallSpecs,
  drawWallSelectionOverlay,
  getWallControlPoint,
  getWallSegments,
  isWallCurved,
} from './wallTools';

let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let rafId: number | null = null;

// Brightness RGB multipliers for 'multiply' lighting mask:
// Step 0 = Darkness (also used for revealed areas out of LoS)
// Step 1 = Dim light
// Step 2 = Normal light (#ffffff => 1.0x original map color)
// Step 3 = Bright light (#ffffff => 1.0x original map color)
const SUPER_DARK_RGB = 'rgb(8, 10, 16)';
const DARKNESS_RGB = 'rgb(52, 60, 80)';
const DIM_RGB = 'rgb(148, 156, 176)';
const DARKVISION_RGB = 'rgb(168, 178, 198)';
const NORMAL_RGB = '#ffffff';
const FOG_BLACK = '#030407';

interface ComputedViewer {
  token: Token;
  x: number;
  y: number;
  vision: ResolvedTokenVision;
  closeHalfExtent: number;
  losPoly: VisibilityHit[];
  nudgedLosPoly: Point[];
}

interface ComputedLight {
  source: LightSource;
  pos: Point;
  poly: VisibilityHit[];
  nudgedPoly: Point[];
}

interface VisionFrameState {
  bounds: Bounds;
  blockingSegs: Segment[];
  pcViewers: ComputedViewer[];
  lightSources: ComputedLight[];
  darknessSpells: ComputedLight[];
  baseAmbientStep: number;
}

let cachedVisionKey = '';
let cachedVisionState: VisionFrameState | null = null;
let lastFogRevealKey = '';
let onFogRevealedCallback: (() => void) | null = null;

const sightScratchCanvas = document.createElement('canvas');
const sightScratchCtx = sightScratchCanvas.getContext('2d')!;

export function setOnFogRevealedCallback(cb: () => void): void {
  onFogRevealedCallback = cb;
}

let losRevision = 0;

export function invalidateLosCache(): void {
  cachedVisionKey = '';
  losRevision++;
}

export function forceFogRevealResync(): void {
  cachedVisionKey = '';
  lastFogRevealKey = '';
}

export function initRenderer(targetCanvas: HTMLCanvasElement): void {
  const context = targetCanvas.getContext('2d');
  if (!context) {
    throw new Error('Could not initialize 2D context for table canvas');
  }
  canvas = targetCanvas;
  ctx = context;
  setMapObjectRedrawCallback(draw);

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => resizeCanvas());
    ro.observe(targetCanvas);
  }
  const watchDpr = () => {
    const dpr = window.devicePixelRatio || 1;
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const onDprChange = () => {
      resizeCanvas();
      watchDpr();
    };
    mq.addEventListener('change', onDprChange, { once: true });
  };
  watchDpr();
}

export function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || window.innerWidth;
  const cssH = canvas.clientHeight || window.innerHeight;
  const nextW = Math.floor(cssW * dpr);
  const nextH = Math.floor(cssH * dpr);
  if (canvas.width === nextW && canvas.height === nextH) {
    return;
  }
  canvas.width = nextW;
  canvas.height = nextH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

function feetToWorldPx(feet: number): number {
  const scale = rulesConfig.feetPerSquare || 5;
  return (feet / scale) * grid.size;
}

function ambientToStep(level: AmbientLightLevel): number {
  switch (level) {
    case 'darkness':
      return 0;
    case 'dim':
      return 1;
    case 'normal':
      return 2;
    case 'bright':
      return 3;
    default:
      return 0;
  }
}

function stepToRgb(step: number): string {
  if (step <= 0) return DARKNESS_RGB;
  if (step === 1) return DIM_RGB;
  return NORMAL_RGB;
}

export function traceAmbientZonePath(
  targetCtx: CanvasRenderingContext2D,
  z: { shape: 'rect' | 'circle'; x: number; y: number; w: number; h: number }
): void {
  targetCtx.beginPath();
  if (z.shape === 'circle') {
    const rx = Math.max(4, z.w / 2);
    const ry = Math.max(4, z.h / 2);
    targetCtx.ellipse(z.x, z.y, rx, ry, 0, 0, Math.PI * 2);
  } else {
    targetCtx.rect(z.x - z.w / 2, z.y - z.h / 2, z.w, z.h);
  }
}

export function isPointInAmbientZone(
  wx: number,
  wy: number,
  z: AmbientZone
): boolean {
  const hw = Math.max(4, z.w / 2);
  const hh = Math.max(4, z.h / 2);
  if (z.shape === 'circle') {
    const dx = (wx - z.x) / hw;
    const dy = (wy - z.y) / hh;
    return dx * dx + dy * dy <= 1;
  }
  return Math.abs(wx - z.x) <= hw && Math.abs(wy - z.y) <= hh;
}

export function findAmbientZoneAt(wx: number, wy: number): AmbientZone | null {
  for (let i = lighting.zones.length - 1; i >= 0; i--) {
    if (isPointInAmbientZone(wx, wy, lighting.zones[i])) {
      return lighting.zones[i];
    }
  }
  return null;
}

function getEffectiveAmbientStepAt(
  wx: number,
  wy: number,
  baseStep: number
): number {
  if (!lighting.enabled || lighting.zones.length === 0) return baseStep;
  let step = baseStep;
  for (const z of lighting.zones) {
    if (!z.enabled) continue;
    if (isPointInAmbientZone(wx, wy, z)) {
      step = ambientToStep(z.ambient);
    }
  }
  return step;
}

function ambientZoneStyle(level: AmbientLightLevel): {
  stroke: string;
  fill: string;
  label: string;
} {
  switch (level) {
    case 'bright':
      return {
        stroke: '#fef08a',
        fill: 'rgba(254, 240, 138, 0.11)',
        label: 'Bright',
      };
    case 'normal':
      return {
        stroke: '#fbbf24',
        fill: 'rgba(251, 191, 36, 0.11)',
        label: 'Normal',
      };
    case 'dim':
      return {
        stroke: '#60a5fa',
        fill: 'rgba(96, 165, 250, 0.11)',
        label: 'Dim',
      };
    case 'darkness':
      return {
        stroke: '#818cf8',
        fill: 'rgba(67, 56, 202, 0.16)',
        label: 'Darkness',
      };
  }
}

export function resolveDraftAmbientZoneBounds(draft: {
  shape: 'rect' | 'circle';
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}): { x: number; y: number; w: number; h: number } {
  if (draft.shape === 'circle') {
    const r = Math.hypot(draft.curX - draft.startX, draft.curY - draft.startY);
    return { x: draft.startX, y: draft.startY, w: r * 2, h: r * 2 };
  }
  return {
    x: (draft.startX + draft.curX) / 2,
    y: (draft.startY + draft.curY) / 2,
    w: Math.abs(draft.curX - draft.startX),
    h: Math.abs(draft.curY - draft.startY),
  };
}

function drawAmbientZonesGmOverlay(): void {
  const showZones =
    lighting.zones.length > 0 &&
    (lighting.enabled ||
      runtime.activeTool === 'draw-ambient-zone' ||
      runtime.selectedAmbientZoneId !== null);

  if (showZones) {
    for (const z of lighting.zones) {
      const st = ambientZoneStyle(z.ambient);
      const isSelected = z.id === runtime.selectedAmbientZoneId;
      ctx.save();
      ctx.globalAlpha = z.enabled ? 1 : 0.4;
      traceAmbientZonePath(ctx, z);
      ctx.fillStyle = st.fill;
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#ffffff' : st.stroke;
      ctx.lineWidth = (isSelected ? 2.5 : 1.5) / camera.zoom;
      if (!isSelected) {
        ctx.setLineDash([8 / camera.zoom, 5 / camera.zoom]);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Compact label pill
      const fontSize = Math.max(10, 12 / camera.zoom);
      ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
      const text = `${z.name} • ${st.label}${z.enabled ? '' : ' (Off)'}`;
      const padX = 6 / camera.zoom;
      const padY = 3 / camera.zoom;
      const tw = ctx.measureText(text).width;
      const lx = z.x - tw / 2 - padX;
      const ly = z.y - fontSize / 2 - padY;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(lx, ly, tw + padX * 2, fontSize + padY * 2);
      ctx.fillStyle = st.stroke;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, z.x, z.y);
      ctx.restore();
    }
  }

  // Live drag preview while drawing a new Ambient Zone
  if (runtime.draftAmbientZone) {
    const d = runtime.draftAmbientZone;
    const b = resolveDraftAmbientZoneBounds(d);
    const st = ambientZoneStyle(d.ambient);
    ctx.save();
    traceAmbientZonePath(ctx, { shape: d.shape, ...b });
    ctx.fillStyle = st.fill;
    ctx.fill();
    ctx.strokeStyle = st.stroke;
    ctx.lineWidth = 2 / camera.zoom;
    ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Low-Light Vision doubles the dim band (e.g. Torch 20/40 ft -> 20/60 ft).
 */
function getEffectiveOuterFt(light: LightSource, lowLight: boolean): number {
  if (!lowLight) return light.outerRadiusFt;
  const dimBand = Math.max(0, light.outerRadiusFt - light.innerRadiusFt);
  return light.innerRadiusFt + dimBand * 2;
}

function nudgePolygonOutward(
  poly: VisibilityHit[],
  ox: number,
  oy: number,
  nudgePx = 2.5
): Point[] {
  return poly.map((pt) => {
    const dx = pt.x - ox;
    const dy = pt.y - oy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return { x: pt.x, y: pt.y };
    return {
      x: pt.x + (dx / len) * nudgePx,
      y: pt.y + (dy / len) * nudgePx,
    };
  });
}

function tracePolyPath(
  targetCtx: CanvasRenderingContext2D,
  poly: Point[]
): boolean {
  if (poly.length < 3) return false;
  targetCtx.beginPath();
  targetCtx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    targetCtx.lineTo(poly[i].x, poly[i].y);
  }
  targetCtx.closePath();
  return true;
}

function getTokenCloseHalfExtent(token: Token): number {
  const r = token.size ?? getTokenRadius();
  const squares = Math.max(1, Math.round((r * 2) / grid.size));
  return (squares * grid.size) / 2 + feetToWorldPx(5);
}

function getVisionFrameState(): VisionFrameState {
  const pad = Math.max(400, 400 / camera.zoom);
  const q = 256;
  const viewLeft = -camera.x / camera.zoom - pad;
  const viewTop = -camera.y / camera.zoom - pad;
  const viewRight = (window.innerWidth - camera.x) / camera.zoom + pad;
  const viewBottom = (window.innerHeight - camera.y) / camera.zoom + pad;

  const bounds: Bounds = {
    left: Math.floor(Math.min(-pad, viewLeft) / q) * q,
    top: Math.floor(Math.min(-pad, viewTop) / q) * q,
    right:
      Math.ceil(Math.max((fogCanvas.width || 2048) + pad, viewRight) / q) * q,
    bottom:
      Math.ceil(Math.max((fogCanvas.height || 2048) + pad, viewBottom) / q) * q,
  };

  const blockingWalls = walls.filter((w) => w.type === 'wall' || !w.open);
  const pcTokens = tokens.filter((t) => hasPlayerVision(t));
  const activeLights = lights.filter((l) => l.enabled);

  const key = [
    `${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}`,
    `${grid.size},${grid.offsetX},${grid.offsetY},${rulesConfig.feetPerSquare}`,
    `${los.enabled ? 1 : 0},${lighting.enabled ? 1 : 0},${lighting.ambient},${lighting.visionMode},${runtime.charactersLoaded ? 1 : 0}`,
    lighting.zones
      .map(
        (z) =>
          `${z.id}:${z.shape}:${z.ambient}:${z.enabled ? 1 : 0}:${Math.round(z.x)},${Math.round(z.y)},${Math.round(z.w)},${Math.round(z.h)}`
      )
      .join(';'),
    pcTokens
      .map((t) => {
        const v = resolveTokenVision(t);
        return `${t.id}:${Math.round(t.x * 2)},${Math.round(t.y * 2)},${t.size ?? ''},${v.lowLight ? 1 : 0},${v.darkvisionFt},${v.seeInDarkness ? 1 : 0}`;
      })
      .join(';'),
    activeLights
      .map((l) => {
        const p = resolveLightPosition(l);
        return `${l.id}:${Math.round(p.x * 2)},${Math.round(p.y * 2)},${l.kind},${l.spellLevel},${l.innerRadiusFt},${l.outerRadiusFt},${l.color}`;
      })
      .join(';'),
    blockingWalls
      .map(
        (w) =>
          `${w.id}:${w.x1},${w.y1},${w.x2},${w.y2},${w.mx ?? ''},${w.my ?? ''},${w.open ? 1 : 0}`
      )
      .join(';'),
  ].join('|');

  if (key === cachedVisionKey && cachedVisionState) {
    return cachedVisionState;
  }

  const blockingSegs = blockingWalls.flatMap((w) => getWallSegments(w));

  const pcViewers: ComputedViewer[] = pcTokens.map((t) => {
    const vision = resolveTokenVision(t);
    const losPoly = computeVisibilityPolygon(t.x, t.y, blockingSegs, bounds);
    return {
      token: t,
      x: t.x,
      y: t.y,
      vision,
      closeHalfExtent: getTokenCloseHalfExtent(t),
      losPoly,
      nudgedLosPoly: nudgePolygonOutward(losPoly, t.x, t.y, 2.5),
    };
  });

  const lightSources: ComputedLight[] = [];
  const darknessSpells: ComputedLight[] = [];

  for (const l of activeLights) {
    const pos = resolveLightPosition(l);
    const poly = computeVisibilityPolygon(pos.x, pos.y, blockingSegs, bounds);
    const entry: ComputedLight = {
      source: l,
      pos,
      poly,
      nudgedPoly: nudgePolygonOutward(poly, pos.x, pos.y, 2.5),
    };
    if (l.kind === 'darkness-spell') {
      darknessSpells.push(entry);
    } else {
      lightSources.push(entry);
    }
  }

  const baseAmbientStep = lighting.enabled
    ? ambientToStep(lighting.ambient)
    : 2;

  cachedVisionKey = key;
  cachedVisionState = {
    bounds,
    blockingSegs,
    pcViewers,
    lightSources,
    darknessSpells,
    baseAmbientStep,
  };
  return cachedVisionState;
}

function isFogRevealedAt(wx: number, wy: number): boolean {
  if (!fog.enabled) return true;
  const ix = Math.round(wx);
  const iy = Math.round(wy);
  if (
    ix < 0 ||
    iy < 0 ||
    ix >= fogCanvas.width ||
    iy >= fogCanvas.height
  ) {
    return false;
  }
  const pixel = fogCtx.getImageData(ix, iy, 1, 1).data;
  return pixel[3] < 180;
}

/**
 * Checks whether a world coordinate (px, py) is currently within the shared
 * party's active sight (LoS + light/vision/5ft sense).
 */
export function isWorldPointSeenByParty(px: number, py: number): boolean {
  if (!los.enabled && !lighting.enabled) {
    return isFogRevealedAt(px, py);
  }

  const state = getVisionFrameState();
  if (state.pcViewers.length === 0) return false;

  // Determine highest darkness spell covering (px, py) and whether a higher [light] spell counters it
  let maxDarkSpellHere = -1;
  for (const d of state.darknessSpells) {
    const r = Math.max(
      4,
      feetToWorldPx(d.source.outerRadiusFt || d.source.innerRadiusFt)
    );
    if (
      Math.hypot(px - d.pos.x, py - d.pos.y) <= r &&
      pointInPolygon(px, py, d.poly)
    ) {
      maxDarkSpellHere = Math.max(maxDarkSpellHere, d.source.spellLevel);
    }
  }

  let counteredByHigherLight = false;
  if (maxDarkSpellHere >= 0) {
    for (const l of state.lightSources) {
      if (
        l.source.kind === 'light-spell' &&
        l.source.spellLevel > maxDarkSpellHere
      ) {
        const r = Math.max(4, feetToWorldPx(l.source.outerRadiusFt));
        if (
          Math.hypot(px - l.pos.x, py - l.pos.y) <= r &&
          pointInPolygon(px, py, l.poly)
        ) {
          counteredByHigherLight = true;
          break;
        }
      }
    }
  }

  const inMagicalDarkness = maxDarkSpellHere >= 0 && !counteredByHigherLight;
  const inSupernaturalDarkness =
    maxDarkSpellHere >= 3 && !counteredByHigherLight;

  for (const v of state.pcViewers) {
    if (los.enabled && !pointInPolygon(px, py, v.losPoly)) {
      continue;
    }

    // 1. Immediate 5-ft sense around viewer's square always perceives adjacent space
    if (
      Math.abs(px - v.x) <= v.closeHalfExtent &&
      Math.abs(py - v.y) <= v.closeHalfExtent
    ) {
      return true;
    }

    if (inSupernaturalDarkness && !v.vision.seeInDarkness) {
      continue;
    }

    if (v.vision.seeInDarkness) {
      return true;
    }

    // 2. Darkvision sees through non-supernatural darkness
    if (
      v.vision.darkvisionFt > 0 &&
      Math.hypot(px - v.x, py - v.y) <= feetToWorldPx(v.vision.darkvisionFt)
    ) {
      return true;
    }

    // 3. Ambient illumination >= Dim (when not suppressed by magical darkness)
    const localAmbientStep = getEffectiveAmbientStepAt(px, py, state.baseAmbientStep);
    if (!inMagicalDarkness && localAmbientStep >= 1) {
      return true;
    }

    // 4. Illuminated by any active light source within this viewer's (possibly Low-Light) range
    for (const l of state.lightSources) {
      if (
        inMagicalDarkness &&
        !(
          l.source.kind === 'light-spell' &&
          l.source.spellLevel > maxDarkSpellHere
        )
      ) {
        continue;
      }
      const outerFt = getEffectiveOuterFt(l.source, v.vision.lowLight);
      if (outerFt <= 0) continue;
      const outerPx = feetToWorldPx(outerFt);
      if (
        Math.hypot(px - l.pos.x, py - l.pos.y) <= outerPx &&
        pointInPolygon(px, py, l.poly)
      ) {
        return true;
      }
    }
  }

  return false;
}

export function isTokenVisibleToPlayers(token: Token): boolean {
  if (isEffectiveGmMapView()) return true;
  if (token.hidden) return false;
  if (hasPlayerVision(token) || canControlToken(token)) return true;

  const r = (token.size ?? getTokenRadius()) * 0.55;
  const samples: [number, number][] = [
    [token.x, token.y],
    [token.x - r, token.y],
    [token.x + r, token.y],
    [token.x, token.y - r],
    [token.x, token.y + r],
  ];
  for (const [sx, sy] of samples) {
    if (isWorldPointSeenByParty(sx, sy)) return true;
  }
  return false;
}

export function isLightVisibleToPlayers(light: LightSource): boolean {
  if (isEffectiveGmMapView()) return true;
  const pos = resolveLightPosition(light);
  if (light.enabled && isFogRevealedAt(pos.x, pos.y)) {
    return true;
  }
  return isWorldPointSeenByParty(pos.x, pos.y);
}

export function isDoorVisibleToPlayers(wall: WallSegment): boolean {
  if (isEffectiveGmMapView()) return true;
  if (wall.type !== 'door') return false;
  if (wall.secret && !wall.revealed) return false;

  const midX = (wall.x1 + wall.x2) / 2;
  const midY = (wall.y1 + wall.y2) / 2;
  const dx = wall.x2 - wall.x1;
  const dy = wall.y2 - wall.y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * 3;
  const ny = (dx / len) * 3;

  return (
    isFogRevealedAt(midX + nx, midY + ny) ||
    isFogRevealedAt(midX - nx, midY - ny) ||
    isWorldPointSeenByParty(midX + nx, midY + ny) ||
    isWorldPointSeenByParty(midX - nx, midY - ny)
  );
}

/**
 * Dynamically punches out persistent Fog of War wherever any PC currently has
 * both LoS and sufficient illumination/vision (plus their immediate 5-ft squares).
 */
function revealDynamicFog(): void {
  if (!fog.enabled) return;
  if (fogCanvas.width <= 0 || fogCanvas.height <= 0) return;
  if (
    !runtime.charactersLoaded &&
    tokens.some((t) => t.characterId !== null && t.characterId !== undefined)
  ) {
    return;
  }

  const state = getVisionFrameState();
  const fogKey = `${fogCanvas.width}x${fogCanvas.height}|${cachedVisionKey}`;
  if (fogKey === lastFogRevealKey) return;
  lastFogRevealKey = fogKey;

  if (state.pcViewers.length === 0) return;

  const w = fogCanvas.width;
  const h = fogCanvas.height;

  const paintSightShapes = (target: CanvasRenderingContext2D) => {
    for (const v of state.pcViewers) {
      target.save();
      if (los.enabled) {
        if (!tracePolyPath(target, v.nudgedLosPoly)) {
          target.restore();
          continue;
        }
        target.clip();
      }

      // 1. Base 5-ft squares around PC (always reveals even in darkness)
      target.fillRect(
        v.x - v.closeHalfExtent,
        v.y - v.closeHalfExtent,
        v.closeHalfExtent * 2,
        v.closeHalfExtent * 2
      );

      // 2. Full LoS if scene ambient >= Dim (or creature has see in darkness)
      if (v.vision.seeInDarkness || state.baseAmbientStep >= 1) {
        target.fillRect(0, 0, w, h);
      }

      // 2b. Per-room Ambient Zones (bright/normal/dim zones reveal fog; darkness zones suppress auto-reveal)
      if (lighting.enabled && lighting.zones.length > 0 && !v.vision.seeInDarkness) {
        for (const z of lighting.zones) {
          if (!z.enabled) continue;
          const zStep = ambientToStep(z.ambient);
          if (zStep >= 1) {
            traceAmbientZonePath(target, z);
            target.fill();
          } else {
            target.save();
            target.globalCompositeOperation = 'destination-out';
            traceAmbientZonePath(target, z);
            target.fill();
            target.restore();
          }
        }
      }

      // 3. Darkvision radius
      if (v.vision.darkvisionFt > 0) {
        const dvPx = feetToWorldPx(v.vision.darkvisionFt);
        target.beginPath();
        target.arc(v.x, v.y, dvPx, 0, Math.PI * 2);
        target.fill();
      }

      // 4. Active light sources within this PC's vision (Low-Light doubles dim band)
      for (const l of state.lightSources) {
        const outerFt = getEffectiveOuterFt(l.source, v.vision.lowLight);
        if (outerFt <= 0) continue;
        const outerPx = feetToWorldPx(outerFt);
        target.save();
        if (tracePolyPath(target, l.nudgedPoly)) {
          target.clip();
          target.beginPath();
          target.arc(l.pos.x, l.pos.y, outerPx, 0, Math.PI * 2);
          target.fill();
        }
        target.restore();
      }

      target.restore();
    }
  };

  const hasDarknessZones =
    lighting.enabled &&
    lighting.zones.some((z) => z.enabled && ambientToStep(z.ambient) === 0);

  if (state.darknessSpells.length === 0 && !hasDarknessZones) {
    fogCtx.save();
    fogCtx.globalCompositeOperation = 'destination-out';
    fogCtx.fillStyle = '#000000';
    paintSightShapes(fogCtx);
    fogCtx.restore();
  } else {
    if (sightScratchCanvas.width !== w || sightScratchCanvas.height !== h) {
      sightScratchCanvas.width = w;
      sightScratchCanvas.height = h;
    }
    sightScratchCtx.save();
    sightScratchCtx.globalCompositeOperation = 'source-over';
    sightScratchCtx.clearRect(0, 0, w, h);
    sightScratchCtx.fillStyle = '#ffffff';
    paintSightShapes(sightScratchCtx);

    // Subtract magical darkness areas where sight is suppressed
    sightScratchCtx.globalCompositeOperation = 'destination-out';
    sightScratchCtx.fillStyle = '#000000';
    for (const d of state.darknessSpells) {
      const r = Math.max(
        4,
        feetToWorldPx(d.source.outerRadiusFt || d.source.innerRadiusFt)
      );
      sightScratchCtx.save();
      if (tracePolyPath(sightScratchCtx, d.nudgedPoly)) {
        sightScratchCtx.clip();
        sightScratchCtx.beginPath();
        sightScratchCtx.arc(d.pos.x, d.pos.y, r, 0, Math.PI * 2);
        sightScratchCtx.fill();
      }
      sightScratchCtx.restore();
    }

    // Restore Darkvision over non-supernatural darkness (spellLevel < 3), higher [light] spells, and 5-ft close squares
    sightScratchCtx.globalCompositeOperation = 'source-over';
    sightScratchCtx.fillStyle = '#ffffff';
    const maxDarkLevel = state.darknessSpells.reduce(
      (m, d) => Math.max(m, d.source.spellLevel),
      -1
    );

    for (const v of state.pcViewers) {
      sightScratchCtx.save();
      if (los.enabled && tracePolyPath(sightScratchCtx, v.nudgedLosPoly)) {
        sightScratchCtx.clip();
      }
      sightScratchCtx.fillRect(
        v.x - v.closeHalfExtent,
        v.y - v.closeHalfExtent,
        v.closeHalfExtent * 2,
        v.closeHalfExtent * 2
      );
      if (v.vision.seeInDarkness) {
        sightScratchCtx.fillRect(0, 0, w, h);
      } else if (v.vision.darkvisionFt > 0 && maxDarkLevel < 3) {
        const dvPx = feetToWorldPx(v.vision.darkvisionFt);
        sightScratchCtx.beginPath();
        sightScratchCtx.arc(v.x, v.y, dvPx, 0, Math.PI * 2);
        sightScratchCtx.fill();
      }
      for (const l of state.lightSources) {
        if (
          l.source.kind === 'light-spell' &&
          l.source.spellLevel > maxDarkLevel
        ) {
          const outerFt = getEffectiveOuterFt(l.source, v.vision.lowLight);
          if (outerFt <= 0) continue;
          sightScratchCtx.save();
          if (tracePolyPath(sightScratchCtx, l.nudgedPoly)) {
            sightScratchCtx.clip();
            sightScratchCtx.beginPath();
            sightScratchCtx.arc(
              l.pos.x,
              l.pos.y,
              feetToWorldPx(outerFt),
              0,
              Math.PI * 2
            );
            sightScratchCtx.fill();
          }
          sightScratchCtx.restore();
        }
      }
      sightScratchCtx.restore();
    }
    sightScratchCtx.restore();

    fogCtx.save();
    fogCtx.globalCompositeOperation = 'destination-out';
    fogCtx.drawImage(sightScratchCanvas, 0, 0);
    fogCtx.restore();
  }

  runtime.fogDirty = true;
  onFogRevealedCallback?.();
}

function drawMap(): void {
  if (runtime.mapVideo) {
    if (mapBufferCanvas.width > 0 && mapBufferCanvas.height > 0) {
      ctx.drawImage(mapBufferCanvas, 0, 0);
    }
    return;
  }

  const src = getActiveMapSource();
  if (!src) return;
  ctx.drawImage(src, 0, 0);
}

function drawGrid(): void {
  if (!grid.visible) return;

  const left = -camera.x / camera.zoom;
  const top = -camera.y / camera.zoom;
  const right = left + window.innerWidth / camera.zoom;
  const bottom = top + window.innerHeight / camera.zoom;

  const startX =
    Math.floor((left - grid.offsetX) / grid.size) * grid.size + grid.offsetX;
  const startY =
    Math.floor((top - grid.offsetY) / grid.size) * grid.size + grid.offsetY;

  const alpha =
    typeof grid.opacity === 'number'
      ? Math.min(1, Math.max(0, grid.opacity))
      : 0.25;
  const hex = (grid.color ?? '#ffffff').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
  } else {
    ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
  }
  ctx.lineWidth = 1 / camera.zoom;
  ctx.beginPath();

  for (let x = startX; x <= right; x += grid.size) {
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
  }
  for (let y = startY; y <= bottom; y += grid.size) {
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
  }

  ctx.stroke();
}

const tokenAvatarCache = new Map<string, HTMLImageElement>();

function getTokenAvatarImage(url: string): HTMLImageElement {
  const existing = tokenAvatarCache.get(url);
  if (existing) return existing;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    draw();
  };
  img.src = url;
  tokenAvatarCache.set(url, img);
  return img;
}

function drawTokens(): void {
  const defaultR = getTokenRadius();
  const isGm = isEffectiveGmMapView();

  for (const token of tokens) {
    if (!isTokenVisibleToPlayers(token)) continue;

    const r = token.size ?? defaultR;
    const fontSize = Math.max(10, Math.round(r * 0.6));
    ctx.save();
    if (isGm && token.hidden) {
      ctx.globalAlpha = 0.48;
    }
    ctx.translate(token.x, token.y);
    if (token.rotation) ctx.rotate(token.rotation);

    // Token body
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    // Avatar image clipped inside token circle
    let hasAvatar = false;
    if (token.avatarUrl) {
      const img = getTokenAvatarImage(token.avatarUrl);
      if (img.complete && img.naturalWidth > 0) {
        hasAvatar = true;
        if (token.avatarX === undefined || token.avatarY === undefined) {
          const focus = computeAutoCenter(img);
          token.avatarX = focus.x;
          token.avatarY = focus.y;
          if (token.avatarZoom === undefined) token.avatarZoom = focus.zoom;
        }
        drawCircularAvatar(
          ctx,
          img,
          0,
          0,
          r,
          token.avatarX,
          token.avatarY,
          token.avatarZoom ?? 1
        );
      }
    }

    // Outer ring matches selected token color
    const ringWidth = Math.max(2, Math.min(r * 0.16, r * 0.5));
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1, r - ringWidth / 2), 0, Math.PI * 2);
    ctx.lineWidth = ringWidth;
    ctx.strokeStyle = token.color || '#22c55e';
    ctx.stroke();

    // Label
    ctx.font = `bold ${fontSize}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (hasAvatar) {
      ctx.lineWidth = Math.max(2.5, fontSize * 0.24);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.strokeText(token.label, 0, r * 0.52);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(token.label, 0, r * 0.52);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillText(token.label, 0, 0);
    }

    ctx.restore();
  }
}

function drawFog(): void {
  if (!fog.enabled) return;
  const isGm = isEffectiveGmMapView();

  // In GM view, only render fog at peek opacity when GM Peek or Fog Brush is active
  if (isGm && !fog.peek && runtime.activeTool !== 'fog') {
    return;
  }

  ctx.save();
  ctx.globalAlpha = isGm ? 0.55 : 1;
  ctx.drawImage(fogCanvas, 0, 0);

  // In Player view, mask everything outside the map's fog canvas so viewport edges stay 100% black
  if (!isGm) {
    const left = -camera.x / camera.zoom - 20;
    const top = -camera.y / camera.zoom - 20;
    const right = (window.innerWidth - camera.x) / camera.zoom + 20;
    const bottom = (window.innerHeight - camera.y) / camera.zoom + 20;
    const fw = fogCanvas.width;
    const fh = fogCanvas.height;

    ctx.fillStyle = FOG_BLACK;
    if (top < 0) {
      ctx.fillRect(left, top, right - left, -top);
    }
    if (bottom > fh) {
      ctx.fillRect(left, fh, right - left, bottom - fh);
    }
    if (left < 0) {
      ctx.fillRect(left, 0, -left, fh);
    }
    if (right > fw) {
      ctx.fillRect(fw, 0, right - fw, fh);
    }
  }
  ctx.restore();
}

export function paintFogDot(x: number, y: number): void {
  fogCtx.save();
  fogCtx.globalCompositeOperation =
    fog.tool === 'reveal' ? 'destination-out' : 'source-over';
  fogCtx.fillStyle = FOG_BLACK;
  fogCtx.beginPath();
  fogCtx.arc(x, y, fog.brushSize / 2, 0, Math.PI * 2);
  fogCtx.fill();
  fogCtx.restore();
}

export function paintFogLine(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): void {
  fogCtx.save();
  fogCtx.globalCompositeOperation =
    fog.tool === 'reveal' ? 'destination-out' : 'source-over';
  fogCtx.strokeStyle = FOG_BLACK;
  fogCtx.lineWidth = fog.brushSize;
  fogCtx.lineCap = 'round';
  fogCtx.lineJoin = 'round';
  fogCtx.beginPath();
  fogCtx.moveTo(x1, y1);
  fogCtx.lineTo(x2, y2);
  fogCtx.stroke();
  fogCtx.restore();
}

function drawMeasurement(
  c1: number,
  r1: number,
  c2: number,
  r2: number,
  color = '#ffe066'
): void {
  const p1 = cellToWorldCenter(c1, r1);
  const p2 = cellToWorldCenter(c2, r2);
  const feet = pathfinderDistanceFt(c1, r1, c2, r2);
  const scale = rulesConfig.feetPerSquare || 5;
  const squares = Math.round((feet / scale) * 10) / 10;
  const label = `${feet} ft (${squares} sq)`;

  ctx.save();
  const invZoom = 1 / camera.zoom;

  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.lineWidth = 3 * invZoom;
  ctx.strokeStyle = color;
  ctx.setLineDash([8 * invZoom, 6 * invZoom]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = color;
  for (const pt of [p1, p2]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 5 * invZoom, 0, Math.PI * 2);
    ctx.fill();
  }

  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2 - 18 * invZoom;
  ctx.font = `bold ${14 * invZoom}px system-ui, sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = 10 * invZoom;
  const boxW = textW + padX * 2;
  const boxH = 26 * invZoom;

  ctx.fillStyle = 'rgba(20, 22, 28, 0.9)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * invZoom;
  ctx.beginPath();
  ctx.roundRect(midX - boxW / 2, midY - boxH / 2, boxW, boxH, 6 * invZoom);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, midX, midY);

  ctx.restore();
}

function drawMeasurements(): void {
  for (const drag of activeDrags.values()) {
    const cur = worldToCell(drag.token.x, drag.token.y);
    drawMeasurement(drag.startCol, drag.startRow, cur.col, cur.row, '#74c0fc');
  }
  for (const ruler of activeRulers.values()) {
    drawMeasurement(
      ruler.startCol,
      ruler.startRow,
      ruler.endCol,
      ruler.endRow,
      '#ffe066'
    );
  }
}

function drawSteppedLightSource(
  targetCtx: CanvasRenderingContext2D,
  pos: Point,
  innerPx: number,
  outerPx: number,
  innerColor: string,
  outerColor: string,
  falloffColor: string
): void {
  if (outerPx <= 0) return;
  const grad = targetCtx.createRadialGradient(
    pos.x,
    pos.y,
    0,
    pos.x,
    pos.y,
    outerPx
  );

  if (innerPx > 0.5) {
    const innerRatio = Math.min(0.96, innerPx / outerPx);
    const innerFeatherStart = Math.max(0, innerRatio * 0.9);
    grad.addColorStop(0, innerColor);
    grad.addColorStop(innerFeatherStart, innerColor);
    grad.addColorStop(innerRatio, outerColor);
    if (innerRatio < 0.93) {
      grad.addColorStop(0.93, outerColor);
    }
    grad.addColorStop(1, falloffColor);
  } else {
    grad.addColorStop(0, outerColor);
    grad.addColorStop(0.88, outerColor);
    grad.addColorStop(1, falloffColor);
  }

  targetCtx.fillStyle = grad;
  targetCtx.beginPath();
  targetCtx.arc(pos.x, pos.y, outerPx, 0, Math.PI * 2);
  targetCtx.fill();
}

function drawSoftBandCircle(
  targetCtx: CanvasRenderingContext2D,
  pos: Point,
  radiusPx: number,
  bandColor: string,
  falloffColor: string
): void {
  if (radiusPx <= 0) return;
  const grad = targetCtx.createRadialGradient(
    pos.x,
    pos.y,
    0,
    pos.x,
    pos.y,
    radiusPx
  );
  grad.addColorStop(0, bandColor);
  grad.addColorStop(0.93, bandColor);
  grad.addColorStop(1, falloffColor);
  targetCtx.fillStyle = grad;
  targetCtx.beginPath();
  targetCtx.arc(pos.x, pos.y, radiusPx, 0, Math.PI * 2);
  targetCtx.fill();
}

function drawColorLightTints(state: VisionFrameState, anyLowLight: boolean): void {
  for (const l of state.lightSources) {
    const outerFt = getEffectiveOuterFt(l.source, anyLowLight);
    if (outerFt <= 0) continue;
    const outerR = Math.max(4, feetToWorldPx(outerFt));
    ctx.save();
    if (tracePolyPath(ctx, l.nudgedPoly)) {
      ctx.clip();
      const grad = ctx.createRadialGradient(
        l.pos.x,
        l.pos.y,
        0,
        l.pos.x,
        l.pos.y,
        outerR
      );
      grad.addColorStop(0, `${l.source.color}2e`);
      grad.addColorStop(1, `${l.source.color}00`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(l.pos.x, l.pos.y, outerR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawGmLoSPeek(state: VisionFrameState): void {
  if (!los.enabled || !los.peek) return;
  const dpr = window.devicePixelRatio || 1;
  if (
    losMaskCanvas.width !== canvas.width ||
    losMaskCanvas.height !== canvas.height
  ) {
    losMaskCanvas.width = canvas.width;
    losMaskCanvas.height = canvas.height;
  }

  losMaskCtx.save();
  losMaskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  losMaskCtx.globalCompositeOperation = 'source-over';
  losMaskCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  losMaskCtx.fillStyle = 'rgba(5, 7, 11, 0.55)';
  losMaskCtx.fillRect(0, 0, window.innerWidth, window.innerHeight);

  losMaskCtx.globalCompositeOperation = 'destination-out';
  losMaskCtx.translate(camera.x, camera.y);
  losMaskCtx.scale(camera.zoom, camera.zoom);
  losMaskCtx.fillStyle = '#000000';

  for (const v of state.pcViewers) {
    if (tracePolyPath(losMaskCtx, v.nudgedLosPoly)) {
      losMaskCtx.fill();
    }
  }
  losMaskCtx.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(losMaskCanvas, 0, 0);
  ctx.restore();
}

/**
 * Unified Player Lighting + Line-of-Sight rendering:
 * - Out-of-LoS areas default to Darkness (unless illuminated by a light source).
 * - In-LoS areas receive scene ambient + stepped light sources (Normal inner, +1 step outer)
 *   + shared party Low-Light (2x dim band) + shared party Darkvision.
 * - Unrevealed areas are subsequently covered at 100% black by drawFog().
 */
function drawLightingAndLos(): void {
  const isGm = isEffectiveGmMapView();
  if (!lighting.enabled && !los.enabled) return;

  const state = getVisionFrameState();
  const anyLowLight = state.pcViewers.some((v) => v.vision.lowLight);

  if (isGm) {
    if (lighting.enabled) {
      drawColorLightTints(state, anyLowLight);
    }
    drawGmLoSPeek(state);
    return;
  }

  // Subtle colored aura tint underneath the multiply illumination mask
  if (lighting.enabled || state.lightSources.length > 0) {
    drawColorLightTints(state, anyLowLight);
  }

  const dpr = window.devicePixelRatio || 1;
  // Render soft lighting mask at 0.5x backing resolution (4x fill-rate savings on 4K displays)
  const LIGHT_MASK_SCALE = 0.5;
  const maskW = Math.max(1, Math.round(canvas.width * LIGHT_MASK_SCALE));
  const maskH = Math.max(1, Math.round(canvas.height * LIGHT_MASK_SCALE));
  if (lightMaskCanvas.width !== maskW || lightMaskCanvas.height !== maskH) {
    lightMaskCanvas.width = maskW;
    lightMaskCanvas.height = maskH;
  }

  lightMaskCtx.save();
  lightMaskCtx.setTransform(
    dpr * LIGHT_MASK_SCALE,
    0,
    0,
    dpr * LIGHT_MASK_SCALE,
    0,
    0
  );
  lightMaskCtx.globalCompositeOperation = 'source-over';
  // Pass 1: Base backdrop is Darkness everywhere (covers unlit areas AND out-of-LoS areas)
  lightMaskCtx.fillStyle = DARKNESS_RGB;
  lightMaskCtx.fillRect(0, 0, window.innerWidth, window.innerHeight);

  lightMaskCtx.translate(camera.x, camera.y);
  lightMaskCtx.scale(camera.zoom, camera.zoom);

  // Pass 2: Inside Party LoS, apply scene's ambient light level
  lightMaskCtx.globalCompositeOperation = 'lighten';
  if (state.baseAmbientStep > 0) {
    const ambientColor = stepToRgb(state.baseAmbientStep);
    lightMaskCtx.fillStyle = ambientColor;
    if (los.enabled) {
      for (const v of state.pcViewers) {
        if (tracePolyPath(lightMaskCtx, v.nudgedLosPoly)) {
          lightMaskCtx.fill();
        }
      }
    } else {
      const left = -camera.x / camera.zoom - 20;
      const top = -camera.y / camera.zoom - 20;
      const w = window.innerWidth / camera.zoom + 40;
      const h = window.innerHeight / camera.zoom + 40;
      lightMaskCtx.fillRect(left, top, w, h);
    }
  }

  // Pass 2b: Per-room Ambient Zones (override ambient level inside each enabled zone within Party LoS)
  if (lighting.enabled && lighting.zones.length > 0) {
    lightMaskCtx.globalCompositeOperation = 'source-over';
    for (const z of lighting.zones) {
      if (!z.enabled) continue;
      const zColor = stepToRgb(ambientToStep(z.ambient));
      lightMaskCtx.fillStyle = zColor;
      if (los.enabled) {
        for (const v of state.pcViewers) {
          lightMaskCtx.save();
          if (tracePolyPath(lightMaskCtx, v.nudgedLosPoly)) {
            lightMaskCtx.clip();
            traceAmbientZonePath(lightMaskCtx, z);
            lightMaskCtx.fill();
          }
          lightMaskCtx.restore();
        }
      } else {
        traceAmbientZonePath(lightMaskCtx, z);
        lightMaskCtx.fill();
      }
    }
    lightMaskCtx.globalCompositeOperation = 'lighten';
  }

  // Pass 3: Active Light Sources
  const paintLightEntry = (l: ComputedLight) => {
    const outerPx = feetToWorldPx(l.source.outerRadiusFt);
    const innerPx = Math.min(outerPx, feetToWorldPx(l.source.innerRadiusFt));
    if (outerPx <= 0) return;

    // 3a. Base light source (applies both in LoS and in revealed out-of-LoS areas:
    //     0..inner -> Normal, inner..outer -> +1 step from Darkness => Dim)
    lightMaskCtx.save();
    if (tracePolyPath(lightMaskCtx, l.nudgedPoly)) {
      lightMaskCtx.clip();
      drawSteppedLightSource(
        lightMaskCtx,
        l.pos,
        innerPx,
        outerPx,
        NORMAL_RGB,
        DIM_RGB,
        DARKNESS_RGB
      );

      // If scene ambient is Dim (step 1), then inside Party LoS the outer band increases 1 step (Dim -> Normal)
      if (state.baseAmbientStep >= 1) {
        const boostedColor = stepToRgb(Math.min(3, state.baseAmbientStep + 1));
        if (los.enabled) {
          for (const v of state.pcViewers) {
            lightMaskCtx.save();
            if (tracePolyPath(lightMaskCtx, v.nudgedLosPoly)) {
              lightMaskCtx.clip();
              drawSoftBandCircle(
                lightMaskCtx,
                l.pos,
                outerPx,
                boostedColor,
                DARKNESS_RGB
              );
            }
            lightMaskCtx.restore();
          }
        } else {
          drawSoftBandCircle(
            lightMaskCtx,
            l.pos,
            outerPx,
            boostedColor,
            DARKNESS_RGB
          );
        }
      }

      // 3b. Shared Party Low-Light Vision (doubles dim band inside Low-Light viewer's LoS)
      const llOuterFt = getEffectiveOuterFt(l.source, true);
      if (llOuterFt > l.source.outerRadiusFt) {
        const llOuterPx = feetToWorldPx(llOuterFt);
        const llBandColor = stepToRgb(Math.min(3, state.baseAmbientStep + 1));
        for (const v of state.pcViewers) {
          if (!v.vision.lowLight) continue;
          lightMaskCtx.save();
          if (!los.enabled || tracePolyPath(lightMaskCtx, v.nudgedLosPoly)) {
            if (los.enabled) lightMaskCtx.clip();
            drawSoftBandCircle(
              lightMaskCtx,
              l.pos,
              llOuterPx,
              llBandColor,
              DARKNESS_RGB
            );
          }
          lightMaskCtx.restore();
        }
      }
    }
    lightMaskCtx.restore();
  };

  for (const l of state.lightSources) {
    paintLightEntry(l);
  }

  // Pass 4: Non-supernatural [darkness] spells (spellLevel < 3) suppress mundane lights & ambient
  if (state.darknessSpells.some((d) => d.source.spellLevel < 3)) {
    lightMaskCtx.globalCompositeOperation = 'darken';
    for (const d of state.darknessSpells) {
      if (d.source.spellLevel >= 3) continue;
      const r = Math.max(
        4,
        feetToWorldPx(d.source.outerRadiusFt || d.source.innerRadiusFt)
      );
      lightMaskCtx.save();
      if (tracePolyPath(lightMaskCtx, d.nudgedPoly)) {
        lightMaskCtx.clip();
        lightMaskCtx.fillStyle = DARKNESS_RGB;
        lightMaskCtx.beginPath();
        lightMaskCtx.arc(d.pos.x, d.pos.y, r, 0, Math.PI * 2);
        lightMaskCtx.fill();
      }
      lightMaskCtx.restore();
    }
  }

  // Pass 5: Shared Party Darkvision sees through non-magical & L2 [darkness]
  lightMaskCtx.globalCompositeOperation = 'lighten';
  for (const v of state.pcViewers) {
    if (v.vision.darkvisionFt <= 0 && !v.vision.seeInDarkness) continue;
    lightMaskCtx.save();
    if (!los.enabled || tracePolyPath(lightMaskCtx, v.nudgedLosPoly)) {
      if (los.enabled) lightMaskCtx.clip();
      const dvPx = v.vision.seeInDarkness
        ? feetToWorldPx(120)
        : feetToWorldPx(v.vision.darkvisionFt);
      drawSoftBandCircle(
        lightMaskCtx,
        { x: v.x, y: v.y },
        dvPx,
        DARKVISION_RGB,
        DARKNESS_RGB
      );
    }
    lightMaskCtx.restore();
  }

  // Pass 6: Supernatural Deeper Darkness (spellLevel >= 3) blocks even Darkvision
  if (state.darknessSpells.some((d) => d.source.spellLevel >= 3)) {
    lightMaskCtx.globalCompositeOperation = 'darken';
    for (const d of state.darknessSpells) {
      if (d.source.spellLevel < 3) continue;
      const r = Math.max(
        4,
        feetToWorldPx(d.source.outerRadiusFt || d.source.innerRadiusFt)
      );
      lightMaskCtx.save();
      if (tracePolyPath(lightMaskCtx, d.nudgedPoly)) {
        lightMaskCtx.clip();
        lightMaskCtx.fillStyle = SUPER_DARK_RGB;
        lightMaskCtx.beginPath();
        lightMaskCtx.arc(d.pos.x, d.pos.y, r, 0, Math.PI * 2);
        lightMaskCtx.fill();
      }
      lightMaskCtx.restore();
    }

    // See in Darkness pierces even supernatural darkness
    lightMaskCtx.globalCompositeOperation = 'lighten';
    for (const v of state.pcViewers) {
      if (!v.vision.seeInDarkness) continue;
      lightMaskCtx.save();
      if (!los.enabled || tracePolyPath(lightMaskCtx, v.nudgedLosPoly)) {
        if (los.enabled) lightMaskCtx.clip();
        drawSoftBandCircle(
          lightMaskCtx,
          { x: v.x, y: v.y },
          feetToWorldPx(120),
          DARKVISION_RGB,
          DARKNESS_RGB
        );
      }
      lightMaskCtx.restore();
    }
  }

  // Pass 7: Higher-level [light] spells prevail over lower-level [darkness] spells
  if (state.darknessSpells.length > 0) {
    const maxDarknessLevel = state.darknessSpells.reduce(
      (m, d) => Math.max(m, d.source.spellLevel),
      -1
    );
    lightMaskCtx.globalCompositeOperation = 'lighten';
    for (const l of state.lightSources) {
      if (
        l.source.kind === 'light-spell' &&
        l.source.spellLevel > maxDarknessLevel
      ) {
        paintLightEntry(l);
      }
    }
  }

  lightMaskCtx.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(lightMaskCanvas, 0, 0, canvas.width, canvas.height);
  ctx.restore();
}

function drawLightTokens(): void {
  if (lights.length === 0) return;
  const invZoom = 1 / camera.zoom;
  const r = Math.max(10, grid.size * 0.22);

  for (const l of lights) {
    if (l.attachedTokenId !== null) continue;
    if (!isLightVisibleToPlayers(l)) continue;
    ctx.save();
    ctx.beginPath();
    ctx.arc(l.x, l.y, r, 0, Math.PI * 2);
    ctx.fillStyle = l.enabled ? l.color : 'rgba(51, 65, 85, 0.8)';
    ctx.fill();
    ctx.lineWidth = 2 * invZoom;
    ctx.strokeStyle =
      l.id === runtime.selectedLightId ? '#ffe066' : '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.max(9, Math.round(r * 0.65))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(l.name.slice(0, 4), l.x, l.y);
    ctx.restore();
  }
}

function drawLightPlacementCursor(): void {
  if (
    runtime.activeTool !== 'place-light' ||
    !runtime.pendingLight ||
    !runtime.cursorWorldPos
  ) {
    return;
  }

  const preset = runtime.pendingLight;
  const { x, y } = runtime.cursorWorldPos;
  const invZoom = 1 / camera.zoom;
  const r = Math.max(10, grid.size * 0.22);

  ctx.save();

  if (preset.outerRadiusFt > 0) {
    const outerR = feetToWorldPx(preset.outerRadiusFt);
    ctx.beginPath();
    ctx.arc(x, y, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = `${preset.color}88`;
    ctx.lineWidth = 1.5 * invZoom;
    ctx.setLineDash([6 * invZoom, 5 * invZoom]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = preset.color;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2 * invZoom;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${Math.max(9, Math.round(r * 0.65))}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(preset.name.slice(0, 4), x, y);

  const tickInner = 4 * invZoom;
  const tickOuter = 10 * invZoom;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3 * invZoom;
  ctx.beginPath();
  ctx.moveTo(x - tickOuter, y);
  ctx.lineTo(x - tickInner, y);
  ctx.moveTo(x + tickInner, y);
  ctx.lineTo(x + tickOuter, y);
  ctx.moveTo(x, y - tickOuter);
  ctx.lineTo(x, y - tickInner);
  ctx.moveTo(x, y + tickInner);
  ctx.lineTo(x, y + tickOuter);
  ctx.stroke();

  ctx.strokeStyle = '#ffe066';
  ctx.lineWidth = 1.5 * invZoom;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 2.5 * invZoom, 0, Math.PI * 2);
  ctx.fillStyle = '#ffe066';
  ctx.fill();
  ctx.lineWidth = 1 * invZoom;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  ctx.restore();
}

function drawWalls(): void {
  if (walls.length === 0 && !runtime.draftWall && !runtime.wallChain) return;
  const isGm = isEffectiveGmMapView();
  const hasMapArtwork = Boolean(getActiveMapSource());

  const invZoom = 1 / camera.zoom;
  ctx.save();
  ctx.lineCap = 'round';

  for (const w of walls) {
    const isUnrevealedSecret =
      w.type === 'door' && Boolean(w.secret) && !w.revealed;

    // On battlemaps in Player view, hide traced GM wall lines and unrevealed secret doors
    // so only interactive revealed doors render (and are masked by lighting & fog).
    if (!isGm && hasMapArtwork && (w.type === 'wall' || isUnrevealedSecret)) {
      continue;
    }

    ctx.beginPath();
    ctx.moveTo(w.x1, w.y1);
    if (isWallCurved(w)) {
      const cp = getWallControlPoint(w);
      ctx.quadraticCurveTo(cp.x, cp.y, w.x2, w.y2);
    } else {
      ctx.lineTo(w.x2, w.y2);
    }

    if (w.type === 'wall' || (isUnrevealedSecret && !isGm)) {
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 4 * invZoom;
      ctx.setLineDash([]);
    } else if (isUnrevealedSecret && isGm) {
      ctx.strokeStyle = w.open ? '#4ade80' : '#c084fc';
      ctx.lineWidth = 4 * invZoom;
      ctx.setLineDash([6 * invZoom, 4 * invZoom]);
    } else if (w.open) {
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 3 * invZoom;
      ctx.setLineDash([6 * invZoom, 6 * invZoom]);
    } else {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 5 * invZoom;
      ctx.setLineDash([]);
    }
    ctx.stroke();
  }

  if (isGm && runtime.draftWall) {
    const dw = runtime.draftWall;
    ctx.strokeStyle =
      runtime.activeTool === 'los-secret-door'
        ? '#c084fc'
        : dw.type === 'door'
        ? '#38bdf8'
        : '#f59e0b';
    ctx.lineWidth = 4 * invZoom;
    ctx.setLineDash([6 * invZoom, 4 * invZoom]);

    if (dw.type === 'wall' && dw.drawMode === 'rect') {
      const specs = buildRectWallSpecs(dw.x1, dw.y1, dw.x2, dw.y2);
      ctx.beginPath();
      if (specs.length > 0) {
        for (const sp of specs) {
          ctx.moveTo(sp.x1, sp.y1);
          ctx.lineTo(sp.x2, sp.y2);
        }
      } else {
        ctx.moveTo(dw.x1, dw.y1);
        ctx.lineTo(dw.x2, dw.y2);
      }
      ctx.stroke();
    } else if (dw.type === 'wall' && dw.drawMode === 'ellipse') {
      const specs = buildEllipseWallSpecs(dw.x1, dw.y1, dw.x2, dw.y2);
      ctx.beginPath();
      if (specs.length > 0) {
        for (const sp of specs) {
          ctx.moveTo(sp.x1, sp.y1);
          const cp = getWallControlPoint(sp);
          ctx.quadraticCurveTo(cp.x, cp.y, sp.x2, sp.y2);
        }
      } else {
        ctx.moveTo(dw.x1, dw.y1);
        ctx.lineTo(dw.x2, dw.y2);
      }
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(dw.x1, dw.y1);
      ctx.lineTo(dw.x2, dw.y2);
      ctx.stroke();
    }
  }

  if (isGm && runtime.wallChain && runtime.wallChain.points.length > 0) {
    const pts = runtime.wallChain.points;
    const last = pts[pts.length - 1];
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 4 * invZoom;

    if (pts.length >= 2) {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
    }

    if (runtime.wallChain.previewEnd) {
      ctx.setLineDash([6 * invZoom, 4 * invZoom]);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(
        runtime.wallChain.previewEnd.x,
        runtime.wallChain.previewEnd.y
      );
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, 5.5 * invZoom, 0, Math.PI * 2);
    ctx.fillStyle = '#ffe066';
    ctx.fill();
    ctx.lineWidth = 1.75 * invZoom;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
  }

  ctx.restore();
}

function drawWallSnapIndicator(): void {
  const snap = runtime.wallSnapPreview;
  if (!snap) return;
  const invZoom = 1 / camera.zoom;
  ctx.save();
  if (snap.kind === 'endpoint') {
    ctx.beginPath();
    ctx.arc(snap.x, snap.y, 8 * invZoom, 0, Math.PI * 2);
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 2.25 * invZoom;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(snap.x, snap.y, 3 * invZoom, 0, Math.PI * 2);
    ctx.fillStyle = '#4ade80';
    ctx.fill();
  } else {
    const s = 9 * invZoom;
    ctx.translate(snap.x, snap.y);
    ctx.rotate(Math.PI / 4);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.25 * invZoom;
    ctx.strokeRect(-s / 2, -s / 2, s, s);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(-2.5 * invZoom, -2.5 * invZoom, 5 * invZoom, 5 * invZoom);
  }
  ctx.restore();
}

function drawPaint(): void {
  ctx.drawImage(paintCanvas, 0, 0);
  renderPaintObjectsToCtx(ctx);
  ctx.drawImage(paintPreviewCanvas, 0, 0);
}

function drawPaintBrushCursor(): void {
  if (
    runtime.activeTool !== 'paint' ||
    paintState.tool !== 'erase' ||
    !runtime.cursorWorldPos
  ) {
    return;
  }
  const { x, y } = runtime.cursorWorldPos;
  const invZoom = 1 / camera.zoom;
  const r = Math.max(0.5, paintState.size / 2);

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.lineWidth = 3 * invZoom;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5 * invZoom;
  ctx.stroke();
  ctx.restore();
}

function drawAutomations(gmOverlayPass = false): void {
  if (automations.length === 0) return;
  const isGm = isEffectiveGmMapView();
  if (gmOverlayPass && !isGm) return;
  if (!gmOverlayPass && isGm) return;

  const invZoom = 1 / camera.zoom;

  for (const a of automations) {
    if (isAutomationOverlayTemporarilyHidden(a.id)) continue;
    if (!isAutomationVisibleOnCanvas(a)) continue;
    const origin = resolveAutomationOrigin(a.shape);
    if (!isGm && !isFogRevealedAt(origin.x, origin.y) && !isWorldPointSeenByParty(origin.x, origin.y)) {
      continue;
    }

    const isSelected = runtime.selectedAutomationId === a.id;
    const baseColor = !a.enabled
      ? '#64748b'
      : a.disarmed
      ? '#22c55e'
      : a.color || '#f59e0b';
    const strokeColor = isSelected ? '#ffe066' : baseColor;

    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.fillStyle = a.enabled
      ? `${baseColor}26`
      : 'rgba(100, 116, 139, 0.14)';
    ctx.lineWidth = (isSelected ? 3 : 2) * invZoom;
    ctx.setLineDash(
      a.enabled && !a.disarmed
        ? [7 * invZoom, 5 * invZoom]
        : [3 * invZoom, 5 * invZoom]
    );

    const sh = a.shape;
    if (sh.kind === 'point') {
      const half = grid.size * 0.48;
      ctx.save();
      ctx.translate(sh.x, sh.y);
      if (sh.rotation) ctx.rotate(sh.rotation);
      ctx.beginPath();
      ctx.roundRect(-half, -half, half * 2, half * 2, 6 * invZoom);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (sh.kind === 'rect') {
      ctx.save();
      if (sh.rotation) {
        const cx = sh.x + sh.w / 2;
        const cy = sh.y + sh.h / 2;
        ctx.translate(cx, cy);
        ctx.rotate(sh.rotation);
        ctx.translate(-cx, -cy);
      }
      ctx.beginPath();
      ctx.rect(sh.x, sh.y, sh.w, sh.h);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (sh.kind === 'circle' || sh.kind === 'attached') {
      const r = Math.max(grid.size * 0.45, feetToWorldPx(sh.radiusFt || 5));
      ctx.beginPath();
      ctx.arc(origin.x, origin.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (sh.kind === 'cone') {
      const r = Math.max(grid.size * 0.5, feetToWorldPx(sh.radiusFt || 15));
      const a0 = (sh.angleRad || 0) - Math.PI / 4;
      const a1 = (sh.angleRad || 0) + Math.PI / 4;
      ctx.beginPath();
      ctx.moveTo(sh.x, sh.y);
      ctx.arc(sh.x, sh.y, r, a0, a1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (sh.kind === 'line') {
      const wPx = Math.max(12, feetToWorldPx(sh.widthFt || 5));
      ctx.setLineDash([]);
      ctx.lineCap = 'round';
      ctx.lineWidth = wPx;
      ctx.strokeStyle = a.enabled ? `${baseColor}33` : 'rgba(100,116,139,0.18)';
      ctx.beginPath();
      ctx.moveTo(sh.x1, sh.y1);
      ctx.lineTo(sh.x2, sh.y2);
      ctx.stroke();

      ctx.setLineDash([7 * invZoom, 5 * invZoom]);
      ctx.lineWidth = (isSelected ? 3 : 2) * invZoom;
      ctx.strokeStyle = strokeColor;
      ctx.beginPath();
      ctx.moveTo(sh.x1, sh.y1);
      ctx.lineTo(sh.x2, sh.y2);
      ctx.stroke();
    }

    ctx.setLineDash([]);

    // Center badge icon
    const badgeR = Math.max(11, grid.size * 0.22);
    ctx.beginPath();
    ctx.arc(origin.x, origin.y, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = a.enabled ? baseColor : 'rgba(51, 65, 85, 0.9)';
    ctx.fill();
    ctx.lineWidth = 2 * invZoom;
    ctx.strokeStyle = isSelected ? '#ffe066' : '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.max(10, Math.round(badgeR * 0.85))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(!a.enabled ? 'OFF' : a.disarmed ? '✓' : '⚡', origin.x, origin.y);

    const labelY = origin.y + badgeR + 11 * invZoom;
    ctx.font = `bold ${11 * invZoom}px system-ui, sans-serif`;
    const isRevealed = isAutomationRevealedToPlayers(a);
    let lbl = a.disarmed ? `${a.name} (Disarmed)` : a.name;
    if (isGm) {
      const tags: string[] = [];
      if (a.disarmed) tags.push('Disarmed');
      if (isRevealed) tags.push('Revealed');
      if (a.firingMode === 'one-shot' && a.fired) tags.push('Fired');
      if (tags.length > 0) lbl = `${a.name} (${tags.join(', ')})`;
    }
    ctx.lineWidth = 3 * invZoom;
    ctx.strokeStyle = 'rgba(11, 15, 25, 0.9)';
    ctx.strokeText(lbl, origin.x, labelY);
    ctx.fillStyle = isSelected ? '#ffe066' : '#f1f5f9';
    ctx.fillText(lbl, origin.x, labelY);

    ctx.restore();
  }
}

function drawAutomationPlacementPreview(): void {
  if (
    runtime.activeTool !== 'place-automation' ||
    !runtime.pendingAutomationDraft
  ) {
    return;
  }
  const draft = runtime.pendingAutomationDraft;
  const cur = draft.currentWorld ?? runtime.cursorWorldPos;
  if (!cur) return;

  const invZoom = 1 / camera.zoom;
  ctx.save();
  ctx.strokeStyle = '#f59e0b';
  ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
  ctx.lineWidth = 2.5 * invZoom;
  ctx.setLineDash([6 * invZoom, 4 * invZoom]);

  if (draft.shapeKind === 'point') {
    const col = Math.floor((cur.x - grid.offsetX) / grid.size);
    const row = Math.floor((cur.y - grid.offsetY) / grid.size);
    const cx = col * grid.size + grid.offsetX + grid.size / 2;
    const cy = row * grid.size + grid.offsetY + grid.size / 2;
    const half = grid.size * 0.48;
    ctx.beginPath();
    ctx.roundRect(cx - half, cy - half, half * 2, half * 2, 6 * invZoom);
    ctx.fill();
    ctx.stroke();
  } else if (draft.shapeKind === 'circle' || draft.shapeKind === 'attached') {
    const r = Math.max(grid.size * 0.45, feetToWorldPx(draft.radiusFt || 10));
    ctx.beginPath();
    ctx.arc(cur.x, cur.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (draft.shapeKind === 'rect') {
    const start = draft.startWorld ?? cur;
    const x = Math.min(start.x, cur.x);
    const y = Math.min(start.y, cur.y);
    const w = Math.max(grid.size * 0.5, Math.abs(cur.x - start.x));
    const h = Math.max(grid.size * 0.5, Math.abs(cur.y - start.y));
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.stroke();
  } else if (draft.shapeKind === 'cone') {
    const start = draft.startWorld ?? cur;
    const ang =
      draft.startWorld && Math.hypot(cur.x - start.x, cur.y - start.y) > 4
        ? Math.atan2(cur.y - start.y, cur.x - start.x)
        : 0;
    const r = Math.max(grid.size * 0.5, feetToWorldPx(draft.radiusFt || 15));
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.arc(start.x, start.y, r, ang - Math.PI / 4, ang + Math.PI / 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (draft.shapeKind === 'line') {
    const start = draft.startWorld ?? cur;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(cur.x, cur.y);
    ctx.stroke();
  }

  ctx.restore();
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const a = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${a}`;
}

const templateGeomCache = new Map<
  string,
  { visPoly: Point[] | null; cells: { col: number; row: number }[] }
>();

function getCachedTemplateGeometry(
  tpl: Pick<
    SpellTemplate,
    'kind' | 'x' | 'y' | 'sizeFt' | 'angleRad' | 'clipWalls' | 'attachedTokenId'
  >
): {
  visPoly: Point[] | null;
  cells: { col: number; row: number }[];
} {
  const origin = resolveTemplateOrigin(tpl);
  const clip = tpl.clipWalls !== false;
  const key = `${tpl.kind}|${origin.x.toFixed(1)},${origin.y.toFixed(1)}|${tpl.sizeFt}|${(tpl.angleRad ?? 0).toFixed(4)}|${clip ? losRevision : -1}|${grid.size},${grid.offsetX},${grid.offsetY}|${rulesConfig.feetPerSquare}`;
  const cached = templateGeomCache.get(key);
  if (cached) return cached;

  const visPoly = getTemplateVisibilityPolygon(tpl);
  const cells = getSpellTemplateCells(tpl, visPoly);
  if (templateGeomCache.size > 64) {
    templateGeomCache.clear();
  }
  const entry = { visPoly, cells };
  templateGeomCache.set(key, entry);
  return entry;
}

function drawSingleSpellTemplate(
  tpl: Pick<
    SpellTemplate,
    | 'kind'
    | 'x'
    | 'y'
    | 'sizeFt'
    | 'angleRad'
    | 'color'
    | 'opacity'
    | 'clipWalls'
    | 'attachedTokenId'
    | 'roundsRemaining'
  >,
  opts: { isSelected?: boolean; isPreview?: boolean } = {}
): void {
  const gs = Math.max(1, grid.size);
  const scale = rulesConfig.feetPerSquare || 5;
  const lenPx = Math.max(gs * 0.5, (tpl.sizeFt / scale) * gs);
  const invZoom = 1 / camera.zoom;
  const baseColor = tpl.color || '#f97316';
  const opMul = tpl.opacity ?? 1;
  const origin = resolveTemplateOrigin(tpl);
  const { visPoly, cells } = getCachedTemplateGeometry(tpl);

  ctx.save();

  // 1. Highlight affected PF1e 5ft grid squares (already filtered by LoE walls if clipWalls !== false)
  ctx.fillStyle = hexWithAlpha(
    baseColor,
    (opts.isPreview ? 0.14 : 0.2) * opMul
  );
  ctx.strokeStyle = hexWithAlpha(baseColor, 0.35 * opMul);
  ctx.lineWidth = 1 * invZoom;
  for (const cell of cells) {
    const rx = cell.col * gs + grid.offsetX;
    const ry = cell.row * gs + grid.offsetY;
    ctx.fillRect(rx, ry, gs, gs);
    ctx.strokeRect(rx, ry, gs, gs);
  }

  // 2. Crisp geometric overlay & outline (clipped by LoE visibility polygon if clipWalls !== false)
  ctx.save();
  if (visPoly && visPoly.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(visPoly[0].x, visPoly[0].y);
    for (let i = 1; i < visPoly.length; i++) {
      ctx.lineTo(visPoly[i].x, visPoly[i].y);
    }
    ctx.closePath();
    ctx.clip();
  }

  ctx.fillStyle = hexWithAlpha(
    baseColor,
    (opts.isPreview ? 0.1 : 0.14) * opMul
  );
  ctx.strokeStyle = opts.isSelected ? '#ffe066' : baseColor;
  ctx.lineWidth = (opts.isSelected ? 3 : 2) * invZoom;
  if (opts.isPreview) {
    ctx.setLineDash([7 * invZoom, 5 * invZoom]);
  }

  let labelX = origin.x;
  let labelY = origin.y - 14 * invZoom;

  if (tpl.kind === 'radius') {
    ctx.beginPath();
    ctx.arc(origin.x, origin.y, lenPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (tpl.kind === 'cube') {
    const half = lenPx / 2;
    ctx.beginPath();
    ctx.rect(origin.x - half, origin.y - half, lenPx, lenPx);
    ctx.fill();
    ctx.stroke();
  } else if (tpl.kind === 'cone') {
    const a0 = tpl.angleRad - Math.PI / 4;
    const a1 = tpl.angleRad + Math.PI / 4;
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    ctx.arc(origin.x, origin.y, lenPx, a0, a1);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    labelX = origin.x + Math.cos(tpl.angleRad) * (lenPx * 0.55);
    labelY = origin.y + Math.sin(tpl.angleRad) * (lenPx * 0.55);
  } else {
    const x2 = origin.x + Math.cos(tpl.angleRad) * lenPx;
    const y2 = origin.y + Math.sin(tpl.angleRad) * lenPx;
    const nx = -Math.sin(tpl.angleRad) * (gs * 0.5);
    const ny = Math.cos(tpl.angleRad) * (gs * 0.5);
    ctx.beginPath();
    ctx.moveTo(origin.x + nx, origin.y + ny);
    ctx.lineTo(x2 + nx, y2 + ny);
    ctx.lineTo(x2 - nx, y2 - ny);
    ctx.lineTo(origin.x - nx, origin.y - ny);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    labelX = (origin.x + x2) / 2;
    labelY = (origin.y + y2) / 2;
  }
  ctx.restore();

  ctx.setLineDash([]);

  // 3. Highlight affected visible tokens inside the template
  const hitTokens = getTokensInSpellTemplate(tpl, isTokenVisibleToPlayers, cells);
  if (hitTokens.length > 0) {
    ctx.save();
    ctx.strokeStyle = opts.isSelected ? '#ffe066' : baseColor;
    ctx.lineWidth = 3 * invZoom;
    ctx.setLineDash([4 * invZoom, 3 * invZoom]);
    for (const tok of hitTokens) {
      const r = (tok.size ?? getTokenRadius()) + 4 * invZoom;
      ctx.beginPath();
      ctx.arc(tok.x, tok.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Origin anchor dot
  ctx.beginPath();
  ctx.arc(origin.x, origin.y, 4.5 * invZoom, 0, Math.PI * 2);
  ctx.fillStyle = opts.isSelected ? '#ffe066' : baseColor;
  ctx.fill();
  ctx.lineWidth = 1.5 * invZoom;
  ctx.strokeStyle = '#0b0f19';
  ctx.stroke();

  // Size + hit count + duration badge label
  const kindLabel =
    tpl.kind === 'cone'
      ? 'Cone'
      : tpl.kind === 'radius'
        ? 'Radius'
        : tpl.kind === 'cube'
          ? 'Cube'
          : 'Line';
  const parts = [`${tpl.sizeFt} ft ${kindLabel}`];
  if (hitTokens.length > 0) {
    parts.push(`${hitTokens.length} hit`);
  }
  if (typeof tpl.roundsRemaining === 'number' && tpl.roundsRemaining > 0) {
    parts.push(`${tpl.roundsRemaining} rd`);
  }
  const text = parts.join(' · ');
  ctx.font = `bold ${11 * invZoom}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3 * invZoom;
  ctx.strokeStyle = 'rgba(11, 15, 25, 0.9)';
  ctx.strokeText(text, labelX, labelY);
  ctx.fillStyle = opts.isSelected ? '#ffe066' : '#f8fafc';
  ctx.fillText(text, labelX, labelY);

  ctx.restore();
}

function defaultTemplateColor(kind: SpellTemplate['kind']): string {
  if (kind === 'cone') return '#f97316';
  if (kind === 'radius') return '#ef4444';
  if (kind === 'cube') return '#22c55e';
  return '#38bdf8';
}

function drawSpellTemplates(): void {
  for (const tpl of spellTemplates) {
    drawSingleSpellTemplate(tpl, {
      isSelected: tpl.id === runtime.selectedTemplateId,
    });
  }

  if (runtime.pendingTemplateDraft) {
    const d = runtime.pendingTemplateDraft;
    drawSingleSpellTemplate(
      {
        kind: d.kind,
        x: d.x,
        y: d.y,
        sizeFt: d.sizeFt,
        angleRad: d.angleRad,
        color: defaultTemplateColor(d.kind),
        clipWalls: true,
      },
      { isPreview: true }
    );
    return;
  }

  if (
    (runtime.activeTool === 'aoe-cone' ||
      runtime.activeTool === 'aoe-radius' ||
      runtime.activeTool === 'aoe-line' ||
      runtime.activeTool === 'aoe-cube') &&
    runtime.cursorWorldPos
  ) {
    const kind =
      runtime.activeTool === 'aoe-cone'
        ? 'cone'
        : runtime.activeTool === 'aoe-radius'
          ? 'radius'
          : runtime.activeTool === 'aoe-cube'
            ? 'cube'
            : 'line';
    const scale = rulesConfig.feetPerSquare || 5;
    const isOddSquares = Math.round(runtime.aoeSizeFt / scale) % 2 === 1;
    const origin =
      kind === 'line' || (kind === 'cube' && isOddSquares)
        ? snapToGridCenter(runtime.cursorWorldPos.x, runtime.cursorWorldPos.y)
        : snapToGridIntersection(
            runtime.cursorWorldPos.x,
            runtime.cursorWorldPos.y
          );
    drawSingleSpellTemplate(
      {
        kind,
        x: origin.x,
        y: origin.y,
        sizeFt: runtime.aoeSizeFt,
        angleRad: 0,
        color: defaultTemplateColor(kind),
        clipWalls: true,
      },
      { isPreview: true }
    );
  }
}

function drawMapPings(): boolean {
  if (activePings.length === 0) return false;
  const now = performance.now();
  const invZoom = 1 / camera.zoom;
  const maxR = Math.max(grid.size * 1.15, 52 * invZoom);

  for (let i = activePings.length - 1; i >= 0; i--) {
    const ping = activePings[i];
    const elapsed = now - ping.createdAt;
    if (elapsed >= ping.durationMs) {
      activePings.splice(i, 1);
      continue;
    }
    const t = Math.max(0, Math.min(1, elapsed / ping.durationMs));
    const fade = 1 - t;

    ctx.save();
    // 2 staggered expanding ripple rings
    for (let ring = 0; ring < 2; ring++) {
      const rt = (t * 2 + ring * 0.45) % 1;
      const rAlpha = (1 - rt) * fade;
      const radius = 6 * invZoom + rt * maxR;
      ctx.beginPath();
      ctx.arc(ping.x, ping.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = hexWithAlpha(ping.color || '#facc15', rAlpha);
      ctx.lineWidth = (3.5 - rt * 2) * invZoom;
      ctx.stroke();
    }

    // Center dot
    ctx.beginPath();
    ctx.arc(ping.x, ping.y, 5 * invZoom, 0, Math.PI * 2);
    ctx.fillStyle = hexWithAlpha(ping.color || '#facc15', fade);
    ctx.fill();

    // Sender label
    if (ping.label) {
      ctx.font = `bold ${11 * invZoom}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3 * invZoom;
      ctx.strokeStyle = `rgba(11, 15, 25, ${(0.85 * fade).toFixed(2)})`;
      ctx.strokeText(ping.label, ping.x, ping.y - 10 * invZoom);
      ctx.fillStyle = hexWithAlpha('#f8fafc', fade);
      ctx.fillText(ping.label, ping.x, ping.y - 10 * invZoom);
    }
    ctx.restore();
  }

  return activePings.length > 0;
}

function renderFrameNow(): void {
  rafId = null;
  const isGm = isEffectiveGmMapView();

  // Fill opaque table backdrop so 'multiply' lighting mask composites cleanly everywhere
  ctx.save();
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#1a1d24';
  ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
  ctx.restore();

  // Dynamically punch out persistent Fog of War from current party sight
  revealDynamicFog();

  let shakeX = 0;
  let shakeY = 0;
  let hasActiveShake = false;
  if (runtime.cameraShake) {
    if (performance.now() < runtime.cameraShake.until) {
      const mag = runtime.cameraShake.intensity;
      shakeX = (Math.random() * 2 - 1) * mag;
      shakeY = (Math.random() * 2 - 1) * mag;
      hasActiveShake = true;
    } else {
      runtime.cameraShake = null;
    }
  }

  ctx.save();
  ctx.translate(camera.x + shakeX, camera.y + shakeY);
  ctx.scale(camera.zoom, camera.zoom);
  drawMap();
  drawGrid();
  drawPaint();
  drawMapObjects(ctx);

  if (!isGm) {
    // In Player view, draw doors/walls and player-visible automations before lighting & fog
    drawAutomations(false);
    drawWalls();
  }

  const hasActiveVfx = renderActiveVfxToCtx(ctx);
  drawTokens();
  drawLightTokens();
  drawLightingAndLos();

  if (isGm) {
    drawWalls();
    drawAutomations(true);
    drawAmbientZonesGmOverlay();
  }

  drawFog();
  drawSpellTemplates();
  const hasActivePings = drawMapPings();
  drawMeasurements();
  drawWallSelectionOverlay(ctx);
  drawSelectionGizmo(ctx);
  drawWallSnapIndicator();
  drawLightPlacementCursor();
  drawAutomationPlacementPreview();
  drawPaintBrushCursor();
  ctx.restore();

  if (
    !document.hidden &&
    (hasActiveVfx ||
      hasActiveShake ||
      hasActivePings ||
      (runtime.mapIsAnimated && Boolean(runtime.mapImage)))
  ) {
    draw();
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    draw();
  }
});

export function draw(): void {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(renderFrameNow);
}
