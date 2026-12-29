import { api } from '../api';
import { distToSegment, resolveLightPosition } from '../geometry';
import {
  restartMapObjectVideo,
  syncMapObjectsToServer,
} from '../mapObjects';
import { calculateCharacterStats, formatSigned } from '../pf1e/calc';
import { scheduleSave } from '../persistence';
import {
  draw,
  forceFogRevealResync,
  invalidateLosCache,
  isWorldPointSeenByParty,
} from '../renderer';
import {
  activeDrags,
  activeVfx,
  automationAssets,
  automations,
  camera,
  characterCacheById,
  fogCtx,
  grid,
  isEffectiveGmMapView,
  isPcToken,
  lighting,
  lights,
  mapObjects,
  paintObjects,
  rulesConfig,
  runtime,
  snapToGrid,
  tokens,
  walls,
} from '../state';
import { sendSyncAction, sendTokenMoveDelta } from '../sync';
import type {
  ActiveVfxInstance,
  AutomationAudience,
  AutomationCheckConfig,
  AutomationEffect,
  AutomationShape,
  AutomationTargetFilter,
  Point,
  SceneAutomation,
  SfxPresetKind,
  Token,
  VfxPresetKind,
  WallSegment,
} from '../types';
import { saveAndRefreshOpenCharacter } from '../ui/characterSheet';
import { createFloatingWindow } from '../ui/floatingWindow';

interface AutomationEngineCallbacks {
  onAutomationsChanged?: () => void;
  onObjectsChanged?: () => void;
  onOpenCodex?: (query: string) => Promise<void>;
  onRefreshChat?: () => Promise<void>;
  onArchivedHandout?: (archive: {
    id: number;
    ruleId: number;
    nodePath: string;
    title: string;
  }) => void;
}

let engineCallbacks: AutomationEngineCallbacks = {};

export function setAutomationEngineCallbacks(
  cb: AutomationEngineCallbacks
): void {
  engineCallbacks = cb;
}

export function feetToWorldPx(feet: number): number {
  const scale = rulesConfig.feetPerSquare || 5;
  return (feet / scale) * grid.size;
}

export function syncAutomationsToServer(): void {
  if (runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin) {
    sendSyncAction({ action: 'automations:sync', automations });
  }
  engineCallbacks.onAutomationsChanged?.();
  draw();
}

// Track per-turn & drag cooldowns so dragging a token doesn't fire the same trigger 60 times/sec
const recentTriggerTimestamps = new Map<string, number>();
const firedThisTurnSet = new Set<string>();

export function resetPerTurnAutomationCooldowns(): void {
  firedThisTurnSet.clear();
}

// --- 1. Spatial Geometry & Hit Testing ---

export function getAutomationRotationRad(shape: AutomationShape): number {
  switch (shape.kind) {
    case 'point':
    case 'rect':
    case 'circle':
    case 'attached':
      return shape.rotation ?? 0;
    case 'cone':
      return shape.angleRad ?? 0;
    case 'line':
      return Math.atan2(shape.y2 - shape.y1, shape.x2 - shape.x1);
  }
}

export function setAutomationRotationRad(
  shape: AutomationShape,
  angleRad: number
): void {
  switch (shape.kind) {
    case 'point':
    case 'rect':
    case 'circle':
    case 'attached':
      shape.rotation = angleRad;
      break;
    case 'cone':
      shape.angleRad = angleRad;
      break;
    case 'line': {
      const cx = (shape.x1 + shape.x2) / 2;
      const cy = (shape.y1 + shape.y2) / 2;
      const halfLen = Math.max(
        12,
        Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) / 2
      );
      const dx = Math.cos(angleRad) * halfLen;
      const dy = Math.sin(angleRad) * halfLen;
      shape.x1 = cx - dx;
      shape.y1 = cy - dy;
      shape.x2 = cx + dx;
      shape.y2 = cy + dy;
      break;
    }
  }
}

export function resolveAutomationOrigin(shape: AutomationShape): Point {
  switch (shape.kind) {
    case 'point':
    case 'circle':
    case 'cone':
      return { x: shape.x, y: shape.y };
    case 'rect':
      return { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2 };
    case 'line':
      return { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
    case 'attached': {
      if (shape.targetType === 'door') {
        const w = walls.find((seg) => seg.id === shape.targetId);
        if (w) return { x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2 };
      } else if (shape.targetType === 'token') {
        const t = tokens.find((tok) => tok.id === shape.targetId);
        if (t) return { x: t.x, y: t.y };
      } else if (shape.targetType === 'light') {
        const l = lights.find((li) => li.id === shape.targetId);
        if (l) return resolveLightPosition(l);
      }
      return { x: 0, y: 0 };
    }
  }
}

export function getAutomationRadiusPx(shape: AutomationShape): number {
  switch (shape.kind) {
    case 'point':
      return grid.size * 0.5;
    case 'rect':
      return Math.max(grid.size * 0.5, Math.hypot(shape.w, shape.h) / 2);
    case 'circle':
    case 'cone':
      return Math.max(grid.size * 0.5, feetToWorldPx(shape.radiusFt || 10));
    case 'line':
      return Math.max(
        grid.size * 0.5,
        Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) / 2
      );
    case 'attached':
      return Math.max(grid.size * 0.6, feetToWorldPx(shape.radiusFt || 5));
  }
}

export function isPointInAutomationShape(
  px: number,
  py: number,
  shape: AutomationShape
): boolean {
  switch (shape.kind) {
    case 'point': {
      const half = grid.size * 0.5;
      let lx = px - shape.x;
      let ly = py - shape.y;
      if (shape.rotation) {
        const cos = Math.cos(-shape.rotation);
        const sin = Math.sin(-shape.rotation);
        const rx = lx * cos - ly * sin;
        const ry = lx * sin + ly * cos;
        lx = rx;
        ly = ry;
      }
      return Math.abs(lx) <= half && Math.abs(ly) <= half;
    }
    case 'rect': {
      const cx = shape.x + shape.w / 2;
      const cy = shape.y + shape.h / 2;
      let lx = px - cx;
      let ly = py - cy;
      if (shape.rotation) {
        const cos = Math.cos(-shape.rotation);
        const sin = Math.sin(-shape.rotation);
        const rx = lx * cos - ly * sin;
        const ry = lx * sin + ly * cos;
        lx = rx;
        ly = ry;
      }
      return (
        Math.abs(lx) <= Math.abs(shape.w) / 2 &&
        Math.abs(ly) <= Math.abs(shape.h) / 2
      );
    }
    case 'circle': {
      const r = Math.max(grid.size * 0.4, feetToWorldPx(shape.radiusFt || 5));
      return Math.hypot(px - shape.x, py - shape.y) <= r;
    }
    case 'cone': {
      const r = Math.max(grid.size * 0.5, feetToWorldPx(shape.radiusFt || 15));
      const dx = px - shape.x;
      const dy = py - shape.y;
      const dist = Math.hypot(dx, dy);
      if (dist > r) return false;
      if (dist < 4) return true;
      const ang = Math.atan2(dy, dx);
      let diff = ang - (shape.angleRad || 0);
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      return Math.abs(diff) <= Math.PI / 4;
    }
    case 'line': {
      const halfW = Math.max(
        grid.size * 0.35,
        feetToWorldPx(shape.widthFt || 5) / 2
      );
      return (
        distToSegment(px, py, shape.x1, shape.y1, shape.x2, shape.y2) <= halfW
      );
    }
    case 'attached': {
      const origin = resolveAutomationOrigin(shape);
      const r = Math.max(grid.size * 0.65, feetToWorldPx(shape.radiusFt || 5));
      return Math.hypot(px - origin.x, py - origin.y) <= r;
    }
  }
}

export function doesSegmentCrossAutomationShape(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  shape: AutomationShape,
  mode: 'enter' | 'exit' | 'move-through' = 'enter'
): { hit: boolean; hitPoint: Point } {
  const startInside = isPointInAutomationShape(x1, y1, shape);
  const endInside = isPointInAutomationShape(x2, y2, shape);

  if (mode === 'exit') {
    if (startInside && !endInside) {
      return { hit: true, hitPoint: { x: x2, y: y2 } };
    }
    return { hit: false, hitPoint: { x: x2, y: y2 } };
  }

  const dist = Math.hypot(x2 - x1, y2 - y1);
  const stepPx = Math.max(6, grid.size * 0.2);
  const steps = Math.max(1, Math.ceil(dist / stepPx));

  let wasInside = startInside;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const sx = x1 + (x2 - x1) * t;
    const sy = y1 + (y2 - y1) * t;
    const nowInside = isPointInAutomationShape(sx, sy, shape);
    if (mode === 'enter') {
      if (!wasInside && nowInside) {
        return { hit: true, hitPoint: { x: sx, y: sy } };
      }
    } else if (nowInside) {
      return { hit: true, hitPoint: { x: sx, y: sy } };
    }
    wasInside = nowInside;
  }

  return { hit: false, hitPoint: { x: x2, y: y2 } };
}

export function isAutomationRevealedToPlayers(auto: SceneAutomation): boolean {
  return auto.visibility === 'players' || Boolean(auto.spotted);
}

export function toggleAutomationRevealedToPlayers(
  auto: SceneAutomation
): boolean {
  const currentlyRevealed = isAutomationRevealedToPlayers(auto);
  if (currentlyRevealed) {
    auto.spotted = false;
    auto.visibility = 'gm-only';
  } else {
    auto.spotted = true;
    if (auto.visibility === 'gm-only') {
      auto.visibility = 'spotted';
    }
  }
  syncAutomationsToServer();
  return !currentlyRevealed;
}

const testFireHideTimers = new Map<number, ReturnType<typeof setTimeout>>();

export function isAutomationOverlayTemporarilyHidden(autoId: number): boolean {
  if (runtime.testFiringAutomationIds.has(autoId)) return true;
  return activeVfx.some((v) => v.automationId === autoId && !v.persistent);
}

export function beginAutomationTestFireHide(
  auto: SceneAutomation,
  effectsSubset?: AutomationEffect[]
): void {
  const prev = testFireHideTimers.get(auto.id);
  if (prev) {
    clearTimeout(prev);
    testFireHideTimers.delete(auto.id);
  }
  runtime.testFiringAutomationIds.add(auto.id);
  draw();

  const list = effectsSubset ?? [...auto.effects, ...(auto.failEffects ?? [])];
  let maxDelayMs = 0;
  let hasTimedVfx = false;
  for (const eff of list) {
    const d = Math.max(0, eff.delayMs ?? 0);
    if (eff.kind === 'vfx' && !eff.persistent) {
      hasTimedVfx = true;
      if (d > maxDelayMs) maxDelayMs = d;
    }
  }
  // Once any delayed VFX has spawned, activeVfx keeps the overlay hidden until
  // the exact frame the VFX finishes; for non-VFX/persistent effects, hide briefly.
  const holdMs = hasTimedVfx ? maxDelayMs + 150 : 1800;
  const timer = setTimeout(() => {
    testFireHideTimers.delete(auto.id);
    runtime.testFiringAutomationIds.delete(auto.id);
    draw();
  }, holdMs);
  testFireHideTimers.set(auto.id, timer);
}

export function isAutomationVisibleOnCanvas(auto: SceneAutomation): boolean {
  if (isEffectiveGmMapView()) return true;
  return isAutomationRevealedToPlayers(auto);
}

export function findAutomationAt(
  wx: number,
  wy: number
): SceneAutomation | null {
  const isGm = isEffectiveGmMapView();
  const badgeR = Math.max(14, grid.size * 0.26);

  // 1. Check center badge icon first
  for (let i = automations.length - 1; i >= 0; i--) {
    const a = automations[i];
    if (!isGm && !isAutomationVisibleOnCanvas(a)) continue;
    const origin = resolveAutomationOrigin(a.shape);
    if (Math.hypot(wx - origin.x, wy - origin.y) <= badgeR) {
      return a;
    }
  }

  // 2. Check full shape interior
  for (let i = automations.length - 1; i >= 0; i--) {
    const a = automations[i];
    if (!isGm && !isAutomationVisibleOnCanvas(a)) continue;
    if (isPointInAutomationShape(wx, wy, a.shape)) {
      return a;
    }
  }

  return null;
}

function matchesTargetFilter(
  token: Token,
  filter: AutomationTargetFilter = 'pcs'
): boolean {
  const pc = isPcToken(token);
  if (filter === 'pcs') return pc;
  if (filter === 'npcs') return !pc;
  return true;
}

// --- 2. WebAudio Synth & Custom Audio SFX Engine ---

let sharedAudioCtx: AudioContext | null = null;

function getAudioCtx(): AudioContext | null {
  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioContext();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function playAutomationSfx(
  preset: SfxPresetKind = 'click',
  audioUrl?: string,
  volume = 0.7
): void {
  const vol = Math.min(1, Math.max(0.05, volume));

  if ((preset === 'custom-url' || audioUrl) && audioUrl?.trim()) {
    try {
      const audio = new Audio(audioUrl.trim());
      audio.volume = vol;
      void audio.play().catch(() => {});
      return;
    } catch {
      // fall back to synth
    }
  }

  const actx = getAudioCtx();
  if (!actx) return;
  const now = actx.currentTime;

  if (preset === 'click') {
    for (const offset of [0, 0.045]) {
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(offset === 0 ? 1100 : 780, now + offset);
      osc.frequency.exponentialRampToValueAtTime(180, now + offset + 0.04);
      gain.gain.setValueAtTime(vol * 0.6, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.045);
      osc.connect(gain).connect(actx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.05);
    }
    return;
  }

  if (preset === 'explosion') {
    // Sub-bass boom + filtered noise burst
    const osc = actx.createOscillator();
    const oscGain = actx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.75);
    oscGain.gain.setValueAtTime(vol * 0.9, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
    osc.connect(oscGain).connect(actx.destination);
    osc.start(now);
    osc.stop(now + 0.85);

    const bufSize = Math.floor(actx.sampleRate * 0.85);
    const noiseBuf = actx.createBuffer(1, bufSize, actx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (actx.sampleRate * 0.28));
    }
    const noise = actx.createBufferSource();
    noise.buffer = noiseBuf;
    const filter = actx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(950, now);
    filter.frequency.exponentialRampToValueAtTime(140, now + 0.8);
    const nGain = actx.createGain();
    nGain.gain.setValueAtTime(vol * 0.75, now);
    nGain.gain.exponentialRampToValueAtTime(0.01, now + 0.85);
    noise.connect(filter).connect(nGain).connect(actx.destination);
    noise.start(now);
    return;
  }

  if (preset === 'stone-grind') {
    const osc = actx.createOscillator();
    const gain = actx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(62, now);
    osc.frequency.linearRampToValueAtTime(48, now + 0.95);
    const filter = actx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(210, now);
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(vol * 0.55, now + 0.12);
    gain.gain.setValueAtTime(vol * 0.5, now + 0.75);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
    osc.connect(filter).connect(gain).connect(actx.destination);
    osc.start(now);
    osc.stop(now + 1.05);
    return;
  }

  if (preset === 'magic-chime') {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      const t0 = now + idx * 0.08;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(vol * 0.35, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.65);
      osc.connect(gain).connect(actx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.7);
    });
    return;
  }

  if (preset === 'blade-slash') {
    const osc = actx.createOscillator();
    const gain = actx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1450, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.18);
    gain.gain.setValueAtTime(vol * 0.55, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain).connect(actx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
    return;
  }

  if (preset === 'alarm-horn') {
    for (const [offset, freq] of [
      [0, 220],
      [0.32, 277.18],
    ] as const) {
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + offset);
      const filter = actx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, now + offset);
      gain.gain.setValueAtTime(vol * 0.5, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.3);
      osc.connect(filter).connect(gain).connect(actx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.31);
    }
  }
}

// --- 3. Procedural & Custom Media Canvas VFX Engine ---

const vfxMediaCache = new Map<
  string,
  HTMLImageElement | HTMLVideoElement
>();

function isExternalMediaUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    return new URL(url).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function getOrLoadVfxMedia(
  url: string
): HTMLImageElement | HTMLVideoElement | null {
  const clean = url.trim();
  if (!clean) return null;
  const cached = vfxMediaCache.get(clean);
  if (cached) return cached;

  const lower = clean.toLowerCase().split('?')[0];
  const matchedAsset = automationAssets.find((a) => a.url === clean);
  const isVideo =
    lower.endsWith('.webm') ||
    lower.endsWith('.mp4') ||
    lower.endsWith('.m4v') ||
    lower.endsWith('.mov') ||
    lower.endsWith('.ogv') ||
    Boolean(matchedAsset?.mime?.toLowerCase().startsWith('video/'));

  const external = isExternalMediaUrl(clean);

  if (isVideo) {
    const vid = document.createElement('video');
    if (external) vid.crossOrigin = 'anonymous';
    vid.muted = true;
    vid.loop = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vid.preload = 'auto';
    vid.src = clean;
    vid.addEventListener('loadeddata', () => {
      void vid.play().catch(() => {});
      draw();
    });
    vfxMediaCache.set(clean, vid);
    return vid;
  }

  const img = new Image();
  if (external) img.crossOrigin = 'anonymous';
  img.onload = () => draw();
  img.src = clean;
  vfxMediaCache.set(clean, img);
  return img;
}

export function preloadAutomationVfxMedia(): void {
  for (const auto of automations) {
    for (const eff of [...auto.effects, ...(auto.failEffects ?? [])]) {
      if (eff.kind === 'vfx' && eff.mediaUrl?.trim()) {
        getOrLoadVfxMedia(eff.mediaUrl);
      }
    }
  }
}

export function spawnAutomationVfx(params: {
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  radiusPx: number;
  angleRad?: number;
  preset: VfxPresetKind;
  mediaUrl?: string;
  color?: string;
  durationMs?: number;
  persistent?: boolean;
  automationId?: number;
  effectId?: string;
  rectW?: number;
  rectH?: number;
}): void {
  if (
    params.persistent &&
    params.automationId !== undefined &&
    params.effectId
  ) {
    for (let i = activeVfx.length - 1; i >= 0; i--) {
      if (
        activeVfx[i].automationId === params.automationId &&
        activeVfx[i].effectId === params.effectId
      ) {
        activeVfx.splice(i, 1);
      }
    }
  }

  let pendingVideoMedia: HTMLVideoElement | null = null;
  if (params.mediaUrl?.trim()) {
    const media = getOrLoadVfxMedia(params.mediaUrl);
    if (media && media instanceof HTMLVideoElement) {
      if (media.readyState >= 2) {
        try {
          media.currentTime = 0;
        } catch {
          // ignore seek errors before metadata loads
        }
        void media.play().catch(() => {});
      } else {
        pendingVideoMedia = media;
      }
    }
  }

  const inst: ActiveVfxInstance = {
    id: `vfx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    x: params.x,
    y: params.y,
    x2: params.x2,
    y2: params.y2,
    radiusPx: Math.max(24, params.radiusPx),
    angleRad: params.angleRad,
    preset: params.preset,
    mediaUrl: params.mediaUrl,
    color: params.color || '#f97316',
    startTime: performance.now(),
    durationMs: Math.max(400, params.durationMs ?? 1800),
    persistent: params.persistent,
    automationId: params.automationId,
    effectId: params.effectId,
    rectW: params.rectW,
    rectH: params.rectH,
  };
  if (pendingVideoMedia) {
    const vid = pendingVideoMedia;
    vid.addEventListener(
      'loadeddata',
      () => {
        inst.startTime = performance.now();
        try {
          vid.currentTime = 0;
        } catch {
          // ignore
        }
        void vid.play().catch(() => {});
        draw();
      },
      { once: true }
    );
  }
  activeVfx.push(inst);
  draw();
}

export function renderActiveVfxToCtx(
  targetCtx: CanvasRenderingContext2D
): boolean {
  if (activeVfx.length === 0) return false;
  const now = performance.now();
  let needsNextFrame = false;

  for (let i = activeVfx.length - 1; i >= 0; i--) {
    const v = activeVfx[i];

    // Live-sync active VFX with its source automation so moves, resizes, rotations, and edits take effect immediately
    if (v.automationId !== undefined) {
      const liveAuto = automations.find((a) => a.id === v.automationId);
      if (!liveAuto) {
        if (v.persistent) {
          activeVfx.splice(i, 1);
          continue;
        }
      } else {
        const liveOrigin = resolveAutomationOrigin(liveAuto.shape);
        v.x = liveOrigin.x;
        v.y = liveOrigin.y;
        v.angleRad = getAutomationRotationRad(liveAuto.shape);

        const liveEff = v.effectId
          ? [...liveAuto.effects, ...(liveAuto.failEffects ?? [])].find(
              (e) => e.id === v.effectId && e.kind === 'vfx'
            )
          : undefined;

        if (v.effectId && !liveEff && v.persistent) {
          activeVfx.splice(i, 1);
          continue;
        }

        if (liveEff) {
          v.preset = liveEff.vfxPreset || 'fireball';
          v.mediaUrl = liveEff.mediaUrl;
          v.color = liveEff.color || liveAuto.color || '#f97316';
          v.durationMs = Math.max(400, liveEff.durationMs ?? 1800);
          v.persistent = Boolean(liveEff.persistent);
        } else {
          v.color = liveAuto.color || v.color;
        }

        if (liveEff?.radiusFt) {
          v.radiusPx = Math.max(24, feetToWorldPx(liveEff.radiusFt));
          v.rectW = undefined;
          v.rectH = undefined;
        } else if (liveAuto.shape.kind === 'rect') {
          v.radiusPx = Math.max(24, getAutomationRadiusPx(liveAuto.shape));
          v.rectW = Math.max(16, Math.abs(liveAuto.shape.w));
          v.rectH = Math.max(16, Math.abs(liveAuto.shape.h));
        } else {
          v.radiusPx = Math.max(24, getAutomationRadiusPx(liveAuto.shape));
          v.rectW = undefined;
          v.rectH = undefined;
        }
      }
    }

    const elapsed = now - v.startTime;
    const waitingForVideo =
      Boolean(v.mediaUrl?.trim()) &&
      (() => {
        const m = vfxMediaCache.get(v.mediaUrl!.trim());
        return m instanceof HTMLVideoElement && m.readyState < 2 && elapsed < 10000;
      })();
    if (!v.persistent && !waitingForVideo && elapsed >= v.durationMs) {
      activeVfx.splice(i, 1);
      continue;
    }

    const t = waitingForVideo
      ? 0
      : v.persistent
      ? ((elapsed % v.durationMs) / v.durationMs)
      : Math.min(1, elapsed / v.durationMs);
    const fade = v.persistent ? 0.85 : Math.sin(Math.min(1, t) * Math.PI);
    const r = v.radiusPx;

    targetCtx.save();

    if (v.mediaUrl && (v.preset === 'custom-media' || v.mediaUrl.trim())) {
      const media = getOrLoadVfxMedia(v.mediaUrl);
      if (media) {
        if (media instanceof HTMLVideoElement) {
          if (media.readyState >= 2) {
            if (media.paused) void media.play().catch(() => {});
            targetCtx.globalAlpha = v.persistent ? 0.92 : Math.max(0, 1 - t * 0.4);
            targetCtx.translate(v.x, v.y);
            if (v.angleRad) targetCtx.rotate(v.angleRad);
            const drawW = v.rectW ?? r * 2;
            const drawH = v.rectH ?? r * 2;
            targetCtx.drawImage(media, -drawW / 2, -drawH / 2, drawW, drawH);
          }
        } else if (media.complete && media.naturalWidth > 0) {
          targetCtx.globalAlpha = v.persistent ? 0.92 : Math.max(0, 1 - t * 0.4);
          targetCtx.translate(v.x, v.y);
          if (v.angleRad) targetCtx.rotate(v.angleRad);
          const drawW = v.rectW ?? r * 2;
          const drawH = v.rectH ?? r * 2;
          targetCtx.drawImage(media, -drawW / 2, -drawH / 2, drawW, drawH);
        }
      }
      targetCtx.restore();
      needsNextFrame = true;
      continue;
    }

    if (v.preset === 'fireball') {
      const curR = r * (0.25 + 0.85 * Math.pow(t, 0.55));
      const grad = targetCtx.createRadialGradient(
        v.x,
        v.y,
        0,
        v.x,
        v.y,
        curR
      );
      grad.addColorStop(0, `rgba(255, 250, 210, ${0.95 * fade})`);
      grad.addColorStop(0.45, `rgba(251, 146, 60, ${0.85 * fade})`);
      grad.addColorStop(0.8, `rgba(220, 38, 38, ${0.65 * fade})`);
      grad.addColorStop(1, 'rgba(127, 29, 29, 0)');
      targetCtx.fillStyle = grad;
      targetCtx.beginPath();
      targetCtx.arc(v.x, v.y, curR, 0, Math.PI * 2);
      targetCtx.fill();

      // Shockwave ring
      targetCtx.strokeStyle = `rgba(253, 224, 71, ${0.8 * (1 - t)})`;
      targetCtx.lineWidth = Math.max(2, r * 0.06 * (1 - t));
      targetCtx.beginPath();
      targetCtx.arc(v.x, v.y, r * t, 0, Math.PI * 2);
      targetCtx.stroke();
    } else if (v.preset === 'lightning') {
      targetCtx.strokeStyle = `rgba(186, 230, 253, ${0.95 * fade})`;
      targetCtx.shadowColor = '#38bdf8';
      targetCtx.shadowBlur = 14;
      targetCtx.lineWidth = 3;
      const bolts = 5;
      for (let b = 0; b < bolts; b++) {
        const ang = (b / bolts) * Math.PI * 2 + t * 4;
        targetCtx.beginPath();
        targetCtx.moveTo(v.x, v.y);
        const segs = 5;
        for (let s = 1; s <= segs; s++) {
          const frac = s / segs;
          const jitter = (Math.sin(now * 0.04 + b * 7 + s * 13) * r * 0.16);
          const px =
            v.x + Math.cos(ang) * r * frac - Math.sin(ang) * jitter;
          const py =
            v.y + Math.sin(ang) * r * frac + Math.cos(ang) * jitter;
          targetCtx.lineTo(px, py);
        }
        targetCtx.stroke();
      }
    } else if (v.preset === 'poison-cloud') {
      const puffs = 7;
      for (let p = 0; p < puffs; p++) {
        const ang = (p / puffs) * Math.PI * 2 + t * Math.PI * 0.6;
        const dist = r * 0.42 * Math.sin(t * Math.PI + p);
        const px = v.x + Math.cos(ang) * dist;
        const py = v.y + Math.sin(ang) * dist;
        const pr = r * (0.45 + 0.15 * Math.cos(p + t * 3));
        const grad = targetCtx.createRadialGradient(px, py, 0, px, py, pr);
        grad.addColorStop(0, `rgba(74, 222, 128, ${0.48 * fade})`);
        grad.addColorStop(0.6, `rgba(22, 163, 74, ${0.28 * fade})`);
        grad.addColorStop(1, 'rgba(20, 83, 45, 0)');
        targetCtx.fillStyle = grad;
        targetCtx.beginPath();
        targetCtx.arc(px, py, pr, 0, Math.PI * 2);
        targetCtx.fill();
      }
    } else if (v.preset === 'frost-nova') {
      const curR = r * (0.3 + 0.7 * t);
      const grad = targetCtx.createRadialGradient(v.x, v.y, 0, v.x, v.y, curR);
      grad.addColorStop(0, `rgba(224, 242, 254, ${0.9 * fade})`);
      grad.addColorStop(0.65, `rgba(56, 189, 248, ${0.65 * fade})`);
      grad.addColorStop(1, 'rgba(14, 116, 144, 0)');
      targetCtx.fillStyle = grad;
      targetCtx.beginPath();
      targetCtx.arc(v.x, v.y, curR, 0, Math.PI * 2);
      targetCtx.fill();

      targetCtx.strokeStyle = `rgba(224, 242, 254, ${0.85 * fade})`;
      targetCtx.lineWidth = 2.5;
      const spikes = 8;
      for (let s = 0; s < spikes; s++) {
        const a = (s / spikes) * Math.PI * 2;
        targetCtx.beginPath();
        targetCtx.moveTo(v.x, v.y);
        targetCtx.lineTo(v.x + Math.cos(a) * curR, v.y + Math.sin(a) * curR);
        targetCtx.stroke();
      }
    } else if (v.preset === 'magic-rune') {
      targetCtx.translate(v.x, v.y);
      targetCtx.rotate(t * Math.PI * 2);
      targetCtx.strokeStyle = v.color || '#a855f7';
      targetCtx.globalAlpha = Math.max(0.25, fade);
      targetCtx.lineWidth = 2.5;
      targetCtx.beginPath();
      targetCtx.arc(0, 0, r * 0.85, 0, Math.PI * 2);
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.arc(0, 0, r * 0.68, 0, Math.PI * 2);
      targetCtx.stroke();

      const pts = 6;
      targetCtx.beginPath();
      for (let k = 0; k <= pts; k++) {
        const a = ((k * 2) / pts) * Math.PI * 2;
        const px = Math.cos(a) * r * 0.82;
        const py = Math.sin(a) * r * 0.82;
        if (k === 0) targetCtx.moveTo(px, py);
        else targetCtx.lineTo(px, py);
      }
      targetCtx.stroke();
    } else if (v.preset === 'pit-collapse') {
      const openScale = v.persistent ? 1 : Math.min(1, t * 2.5);
      const pr = r * 0.85 * openScale;
      targetCtx.fillStyle = '#07090e';
      targetCtx.strokeStyle = '#64748b';
      targetCtx.lineWidth = 3;
      targetCtx.beginPath();
      const sides = 10;
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        const dent = s % 2 === 0 ? 1 : 0.82;
        const px = v.x + Math.cos(a) * pr * dent;
        const py = v.y + Math.sin(a) * pr * dent;
        if (s === 0) targetCtx.moveTo(px, py);
        else targetCtx.lineTo(px, py);
      }
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.stroke();
    } else if (v.preset === 'dart-volley') {
      targetCtx.strokeStyle = `rgba(226, 232, 240, ${0.95 * fade})`;
      targetCtx.lineWidth = 2.5;
      for (let d = -2; d <= 2; d++) {
        const offset = d * (r * 0.25);
        const startX = v.x - r + t * r * 1.4;
        targetCtx.beginPath();
        targetCtx.moveTo(startX, v.y + offset);
        targetCtx.lineTo(startX + r * 0.45, v.y + offset);
        targetCtx.stroke();
      }
    } else {
      // healing-glow default
      const grad = targetCtx.createRadialGradient(v.x, v.y, 0, v.x, v.y, r);
      grad.addColorStop(0, `rgba(167, 243, 208, ${0.85 * fade})`);
      grad.addColorStop(0.6, `rgba(52, 211, 153, ${0.45 * fade})`);
      grad.addColorStop(1, 'rgba(6, 95, 70, 0)');
      targetCtx.fillStyle = grad;
      targetCtx.beginPath();
      targetCtx.arc(v.x, v.y, r, 0, Math.PI * 2);
      targetCtx.fill();
    }

    targetCtx.restore();
    if (!v.persistent || v.preset === 'magic-rune' || v.preset === 'poison-cloud') {
      needsNextFrame = true;
    }
  }

  return needsNextFrame;
}

// --- 4. GM Handout Modal & Check Prompt Modal ---

function shouldShowForAudience(
  audience: AutomationAudience = 'all',
  triggeringUserId?: number | null
): boolean {
  const myId = runtime.currentUser?.id ?? null;
  const isGm = runtime.currentUser?.role === 'gm';
  if (audience === 'gm-only') return Boolean(isGm);
  if (audience === 'triggering-player') {
    return Boolean(isGm || (myId !== null && myId === triggeringUserId));
  }
  return true;
}

export function openHandoutModal(params: {
  title: string;
  text?: string;
  imageUrl?: string;
}): void {
  const win = createFloatingWindow({
    title: `📜 ${params.title || 'GM Handout'}`,
    x: Math.max(40, Math.round((window.innerWidth - 460) / 2)),
    y: Math.max(40, Math.round((window.innerHeight - 420) / 2)),
    w: 460,
    h: 'auto',
    closable: true,
    collapsible: true,
    rotatable: true,
    resizable: true,
    defaultCollapsed: false,
    onClose: () => {
      win.win.remove();
    },
  });

  win.body.style.display = 'flex';
  win.body.style.flexDirection = 'column';
  win.body.style.gap = '10px';
  win.body.style.maxHeight = '70vh';
  win.body.style.overflowY = 'auto';

  if (params.imageUrl?.trim()) {
    const url = params.imageUrl.trim();
    const lower = url.toLowerCase().split('?')[0];
    const mediaBox = document.createElement('div');
    mediaBox.style.borderRadius = '6px';
    mediaBox.style.overflow = 'hidden';
    mediaBox.style.border = '1px solid var(--border-gold)';
    mediaBox.style.background = '#0b0f19';
    mediaBox.style.display = 'flex';
    mediaBox.style.justifyContent = 'center';

    const matchedAsset = automationAssets.find((a) => a.url === url);
    const isVideo =
      lower.endsWith('.webm') ||
      lower.endsWith('.mp4') ||
      lower.endsWith('.m4v') ||
      lower.endsWith('.mov') ||
      lower.endsWith('.ogv') ||
      Boolean(matchedAsset?.mime?.toLowerCase().startsWith('video/'));

    if (isVideo) {
      const vid = document.createElement('video');
      vid.src = url;
      vid.controls = true;
      vid.autoplay = true;
      vid.loop = true;
      vid.style.maxWidth = '100%';
      vid.style.maxHeight = '320px';
      mediaBox.appendChild(vid);
    } else {
      const img = document.createElement('img');
      img.src = url;
      img.alt = params.title;
      img.style.maxWidth = '100%';
      img.style.maxHeight = '320px';
      img.style.objectFit = 'contain';
      mediaBox.appendChild(img);
    }
    win.body.appendChild(mediaBox);
  }

  if (params.text?.trim()) {
    const noteCard = document.createElement('div');
    noteCard.className = 'lobby-subcard';
    noteCard.style.padding = '10px 12px';
    noteCard.style.lineHeight = '1.5';
    noteCard.style.fontSize = '13px';
    noteCard.style.whiteSpace = 'pre-wrap';
    noteCard.style.color = 'var(--text-main)';
    noteCard.textContent = params.text.trim();
    win.body.appendChild(noteCard);
  }

  const footer = document.createElement('div');
  footer.className = 'panel-row';
  footer.style.justifyContent = 'flex-end';
  footer.style.gap = '6px';

  if (runtime.currentUser?.role === 'gm') {
    const saveCodexBtn = document.createElement('button');
    saveCodexBtn.type = 'button';
    saveCodexBtn.className = 'mini-btn';
    saveCodexBtn.textContent = 'Save to Codex';
    saveCodexBtn.addEventListener('click', async () => {
      saveCodexBtn.disabled = true;
      try {
        const htmlParts: string[] = [];
        if (params.imageUrl?.trim()) {
          htmlParts.push(
            `<p><img src="${params.imageUrl.trim().replace(/"/g, '&quot;')}" style="max-width:100%;border-radius:6px;" /></p>`
          );
        }
        if (params.text?.trim()) {
          const esc = params.text
            .trim()
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n/g, '<br/>');
          htmlParts.push(`<div class="lobby-subcard" style="padding:10px;">${esc}</div>`);
        }
        await api.createPf1eRule({
          title: params.title || 'GM Handout',
          category: 'custom',
          subcategory: 'Handout',
          summary: (params.text || 'GM Handout').slice(0, 120),
          contentHtml: htmlParts.join(''),
        });
        saveCodexBtn.textContent = 'Saved ✓';
      } catch {
        saveCodexBtn.disabled = false;
      }
    });
    footer.appendChild(saveCodexBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'mini-btn';
  closeBtn.textContent = 'Dismiss';
  closeBtn.addEventListener('click', () => {
    win.win.remove();
  });
  footer.appendChild(closeBtn);
  win.body.appendChild(footer);

  win.setOpen(true);
  win.render();
}

// --- 5. PF1e Check Calculation & Interactive Prompt ---

export function resolveTokenCheckBonus(
  token: Token | null | undefined,
  checkType: string
): { label: string; bonus: number } {
  const raw = (checkType || 'save:ref').trim();
  const char =
    token?.characterId !== null && token?.characterId !== undefined
      ? characterCacheById.get(token.characterId)
      : undefined;
  const stats = char ? calculateCharacterStats(char) : null;

  if (raw === 'save:fort') {
    return { label: 'Fortitude Save', bonus: stats?.saves.fort ?? 0 };
  }
  if (raw === 'save:ref') {
    return { label: 'Reflex Save', bonus: stats?.saves.ref ?? 0 };
  }
  if (raw === 'save:will') {
    return { label: 'Will Save', bonus: stats?.saves.will ?? 0 };
  }
  if (raw.startsWith('ability:')) {
    const abil = raw.slice('ability:'.length).toLowerCase() as
      | 'str'
      | 'dex'
      | 'con'
      | 'int'
      | 'wis'
      | 'cha';
    const names: Record<string, string> = {
      str: 'Strength Check',
      dex: 'Dexterity Check',
      con: 'Constitution Check',
      int: 'Intelligence Check',
      wis: 'Wisdom Check',
      cha: 'Charisma Check',
    };
    return {
      label: names[abil] || 'Ability Check',
      bonus: stats?.abilities[abil]?.mod ?? 0,
    };
  }
  if (raw.startsWith('skill:')) {
    const targetSkill = raw
      .slice('skill:'.length)
      .replace(/\*+$/, '')
      .trim()
      .toLowerCase();
    const matched = stats?.skills.find(
      (s) => s.name.replace(/\*+$/, '').trim().toLowerCase() === targetSkill
    );
    const niceName = raw.slice('skill:'.length).replace(/\*+$/, '').trim();
    return {
      label: `${niceName} Check`,
      bonus: matched?.total ?? 0,
    };
  }
  if (raw === 'cmb') {
    return { label: 'CMB Check', bonus: stats?.cmb ?? 0 };
  }
  if (raw === 'init') {
    return { label: 'Initiative Check', bonus: stats?.initiative ?? 0 };
  }
  return { label: 'd20 Check', bonus: 0 };
}

function rollSimpleDiceExpr(expr: string): {
  total: number;
  breakdown: string;
} {
  const clean = expr.trim().replace(/\s+/g, '');
  const terms = clean.match(/[+-]?[^+-]+/g) || ['1d6'];
  let total = 0;
  const parts: string[] = [];

  for (const term of terms) {
    const sign = term.startsWith('-') ? -1 : 1;
    const body = term.replace(/^[+-]/, '');
    const dm = body.match(/^(\d+)d(\d+)$/i);
    if (dm) {
      const count = Math.min(50, Math.max(1, Number(dm[1])));
      const sides = Math.max(2, Number(dm[2]));
      const rolls: number[] = [];
      let sub = 0;
      for (let i = 0; i < count; i++) {
        const r = Math.floor(Math.random() * sides) + 1;
        rolls.push(r);
        sub += r;
      }
      total += sign * sub;
      parts.push(`${sign < 0 ? '-' : parts.length > 0 ? '+' : ''}[${rolls.join(',')}]`);
    } else if (/^\d+$/.test(body)) {
      const n = Number(body);
      total += sign * n;
      parts.push(`${sign < 0 ? '-' : parts.length > 0 ? '+' : ''}${n}`);
    }
  }
  return { total: Math.max(0, total), breakdown: parts.join(' ') };
}

function showGmSecretToast(text: string): void {
  const banner = document.createElement('div');
  banner.className = 'combat-turn-banner visible';
  banner.style.left = '50%';
  banner.style.top = '72px';
  banner.style.zIndex = '9999';
  banner.textContent = text;
  document.body.appendChild(banner);
  setTimeout(() => {
    banner.classList.remove('visible');
    setTimeout(() => banner.remove(), 350);
  }, 4200);
}

export function openInteractiveCheckPrompt(params: {
  automationId: number;
  automationName: string;
  tokenId: number | null;
  tokenLabel: string;
  check: AutomationCheckConfig;
}): void {
  const token =
    params.tokenId !== null
      ? tokens.find((t) => t.id === params.tokenId) ?? null
      : null;
  const { label: checkLabel, bonus } = resolveTokenCheckBonus(
    token,
    params.check.checkType
  );

  const win = createFloatingWindow({
    title: `🎲 ${params.automationName} — Check Required`,
    x: Math.max(40, Math.round((window.innerWidth - 340) / 2)),
    y: Math.max(60, Math.round((window.innerHeight - 200) / 3)),
    w: 340,
    h: 'auto',
    closable: true,
    collapsible: false,
    rotatable: false,
    resizable: false,
    defaultCollapsed: false,
    onClose: () => win.win.remove(),
  });

  win.body.style.display = 'flex';
  win.body.style.flexDirection = 'column';
  win.body.style.gap = '10px';
  win.body.style.padding = '8px';

  const desc = document.createElement('div');
  desc.style.fontSize = '13px';
  desc.style.color = 'var(--text-main)';
  desc.textContent = `${params.tokenLabel} triggered "${params.automationName}" and must roll a ${checkLabel}.`;

  const rollBtn = document.createElement('button');
  rollBtn.type = 'button';
  rollBtn.className = 'mini-btn active';
  rollBtn.style.padding = '8px 14px';
  rollBtn.style.fontSize = '14px';
  rollBtn.style.fontWeight = '700';
  rollBtn.textContent = `Roll ${checkLabel} (${formatSigned(bonus)})`;

  rollBtn.addEventListener('click', async () => {
    rollBtn.disabled = true;
    const modExpr =
      bonus === 0 ? '' : bonus > 0 ? ` + ${bonus}` : ` - ${Math.abs(bonus)}`;

    let total: number | null = null;
    try {
      const chatResp = await api.sendChat(
        `/roll 1d20${modExpr}`,
        `${params.tokenLabel} (${checkLabel})`
      );
      const m = chatResp?.message?.rollResult?.match(/->\s*(-?\d+)\s*$/);
      if (m) total = Number(m[1]);
    } catch {
      // fall back to local roll if chat endpoint failed
    }
    if (total === null || !Number.isFinite(total)) {
      total = Math.floor(Math.random() * 20) + 1 + bonus;
    }
    const passed = total >= params.check.dc;
    void engineCallbacks.onRefreshChat?.();

    win.win.remove();
    const auto = automations.find((a) => a.id === params.automationId);
    if (auto) {
      resolveAutomationCheckOutcome(auto, token, passed, total);
    }
  });

  win.body.append(desc, rollBtn);
  win.setOpen(true);
  win.render();
}

function resolveAutomationCheckOutcome(
  auto: SceneAutomation,
  token: Token | null,
  passed: boolean,
  rolledTotal: number
): void {
  const chk = auto.trigger.check;
  if (passed && chk) {
    if (chk.revealOnSuccess) {
      auto.spotted = true;
      if (auto.visibility === 'gm-only') {
        auto.visibility = 'spotted';
      }
    }
    if (chk.disarmOnSuccess) {
      auto.disarmed = true;
    }
    syncAutomationsToServer();
  }

  const branchEffects = passed
    ? auto.effects
    : auto.failEffects && auto.failEffects.length > 0
    ? auto.failEffects
    : [];

  executeAutomationEffects(auto, branchEffects, {
    triggeringToken: token,
    checkPassed: passed,
    rolledTotal,
  });
}

// --- 6. Effect Execution Pipeline ---

export function handleIncomingAutomationEvent(
  payload: Record<string, unknown>
): void {
  const eventKind = String(payload.eventKind ?? '');

  if (eventKind === 'vfx') {
    spawnAutomationVfx({
      x: Number(payload.x ?? 0),
      y: Number(payload.y ?? 0),
      x2: typeof payload.x2 === 'number' ? payload.x2 : undefined,
      y2: typeof payload.y2 === 'number' ? payload.y2 : undefined,
      radiusPx: Number(payload.radiusPx ?? 64),
      angleRad:
        typeof payload.angleRad === 'number' ? payload.angleRad : undefined,
      preset: (payload.preset as VfxPresetKind) || 'fireball',
      mediaUrl:
        typeof payload.mediaUrl === 'string' ? payload.mediaUrl : undefined,
      color: typeof payload.color === 'string' ? payload.color : '#f97316',
      durationMs: Number(payload.durationMs ?? 1800),
      persistent: Boolean(payload.persistent),
      automationId:
        typeof payload.automationId === 'number'
          ? payload.automationId
          : undefined,
      effectId:
        typeof payload.effectId === 'string' ? payload.effectId : undefined,
      rectW: typeof payload.rectW === 'number' ? payload.rectW : undefined,
      rectH: typeof payload.rectH === 'number' ? payload.rectH : undefined,
    });
    return;
  }

  if (eventKind === 'sfx') {
    playAutomationSfx(
      (payload.preset as SfxPresetKind) || 'click',
      typeof payload.audioUrl === 'string' ? payload.audioUrl : undefined,
      Number(payload.volume ?? 0.7)
    );
    return;
  }

  if (eventKind === 'handout') {
    const audience = (payload.audience as AutomationAudience) || 'all';
    const trigUser =
      typeof payload.triggeringUserId === 'number'
        ? payload.triggeringUserId
        : null;
    if (!shouldShowForAudience(audience, trigUser)) return;
    openHandoutModal({
      title: String(payload.title ?? 'GM Handout'),
      text: typeof payload.text === 'string' ? payload.text : undefined,
      imageUrl:
        typeof payload.imageUrl === 'string' ? payload.imageUrl : undefined,
    });
    return;
  }

  if (eventKind === 'codex') {
    const audience = (payload.audience as AutomationAudience) || 'all';
    const trigUser =
      typeof payload.triggeringUserId === 'number'
        ? payload.triggeringUserId
        : null;
    if (!shouldShowForAudience(audience, trigUser)) return;
    const query = String(payload.query ?? '').trim();
    if (query) {
      void engineCallbacks.onOpenCodex?.(query);
    }
    return;
  }

  if (eventKind === 'camera-shake') {
    if (Boolean(payload.panCamera) && typeof payload.x === 'number' && typeof payload.y === 'number') {
      camera.x = window.innerWidth / 2 - payload.x * camera.zoom;
      camera.y = window.innerHeight / 2 - payload.y * camera.zoom;
    }
    const dur = Number(payload.durationMs ?? 380);
    const intensity = Number(payload.intensity ?? 8);
    if (intensity > 0) {
      runtime.cameraShake = {
        until: performance.now() + dur,
        intensity,
      };
    }
    draw();
    return;
  }

  if (eventKind === 'prompt-check') {
    const targetUserId =
      typeof payload.targetUserId === 'number' ? payload.targetUserId : null;
    const forPcToken = Boolean(payload.forPcToken);
    const myId = runtime.currentUser?.id ?? null;
    const isGm = runtime.currentUser?.role === 'gm';
    const shouldPrompt =
      (forPcToken && !isGm) ||
      (targetUserId !== null ? myId === targetUserId : isGm);
    if (shouldPrompt) {
      openInteractiveCheckPrompt({
        automationId: Number(payload.automationId),
        automationName: String(payload.automationName ?? 'Automation'),
        tokenId:
          typeof payload.tokenId === 'number' ? payload.tokenId : null,
        tokenLabel: String(payload.tokenLabel ?? 'Character'),
        check: payload.check as AutomationCheckConfig,
      });
    }
  }
}

export function executeAutomationEffects(
  auto: SceneAutomation,
  effectsList: AutomationEffect[],
  context: {
    triggeringToken?: Token | null;
    checkPassed?: boolean;
    rolledTotal?: number;
    chainDepth?: number;
  } = {}
): void {
  const depth = context.chainDepth ?? 0;
  if (depth > 5) return;

  const origin = resolveAutomationOrigin(auto.shape);
  const defaultRadiusPx = getAutomationRadiusPx(auto.shape);
  const trigTok = context.triggeringToken ?? null;
  const trigUserId = runtime.currentUser?.id ?? trigTok?.ownerId ?? null;

  for (const eff of effectsList) {
    const delay = Math.max(0, eff.delayMs ?? 0);
    const runOne = () => {
      switch (eff.kind) {
        case 'vfx': {
          const rPx = eff.radiusFt
            ? feetToWorldPx(eff.radiusFt)
            : defaultRadiusPx;
          const rectFit =
            !eff.radiusFt && auto.shape.kind === 'rect'
              ? {
                  rectW: Math.max(16, Math.abs(auto.shape.w)),
                  rectH: Math.max(16, Math.abs(auto.shape.h)),
                }
              : {};
          const vfxPayload = {
            eventKind: 'vfx',
            x: origin.x,
            y: origin.y,
            radiusPx: rPx,
            angleRad: getAutomationRotationRad(auto.shape),
            preset: eff.vfxPreset || 'fireball',
            mediaUrl: eff.mediaUrl,
            color: eff.color || auto.color || '#f97316',
            durationMs: eff.durationMs ?? 1800,
            persistent: Boolean(eff.persistent),
            automationId: auto.id,
            effectId: eff.id,
            ...rectFit,
          };
          handleIncomingAutomationEvent(vfxPayload);
          sendSyncAction({ action: 'automation:event', payload: vfxPayload });
          break;
        }

        case 'sfx': {
          const sfxPayload = {
            eventKind: 'sfx',
            preset: eff.sfxPreset || 'click',
            audioUrl: eff.audioUrl,
            volume: eff.volume ?? 0.75,
          };
          handleIncomingAutomationEvent(sfxPayload);
          sendSyncAction({ action: 'automation:event', payload: sfxPayload });
          break;
        }

        case 'reveal-object': {
          const objType = eff.objectType || 'secret-door';
          const act = eff.objectAction || 'reveal';

          if (objType === 'door' || objType === 'secret-door') {
            const targetDoor =
              eff.targetObjectId !== null && eff.targetObjectId !== undefined
                ? walls.find((w) => w.id === eff.targetObjectId)
                : walls.find(
                    (w) =>
                      w.type === 'door' &&
                      Math.hypot(
                        (w.x1 + w.x2) / 2 - origin.x,
                        (w.y1 + w.y2) / 2 - origin.y
                      ) <= Math.max(grid.size * 1.5, defaultRadiusPx)
                  );
            if (targetDoor) {
              if (act === 'reveal') targetDoor.revealed = true;
              else if (act === 'hide') targetDoor.revealed = false;
              else if (act === 'open') targetDoor.open = true;
              else if (act === 'close') targetDoor.open = false;
              else if (act === 'toggle') targetDoor.open = !targetDoor.open;

              invalidateLosCache();
              sendSyncAction({
                action: 'wall:update',
                id: targetDoor.id,
                x1: targetDoor.x1,
                y1: targetDoor.y1,
                x2: targetDoor.x2,
                y2: targetDoor.y2,
                mx: targetDoor.mx ?? null,
                my: targetDoor.my ?? null,
                groupId: null,
                open: targetDoor.open,
                revealed: targetDoor.revealed,
              });
              draw();
            }
          } else if (objType === 'paint') {
            let changed = false;
            for (const po of paintObjects) {
              const matchesId =
                eff.targetObjectId !== null && eff.targetObjectId !== undefined
                  ? po.id === eff.targetObjectId
                  : true;
              if (!matchesId) continue;
              if (act === 'reveal') po.hiddenFromPlayers = false;
              else if (act === 'hide') po.hiddenFromPlayers = true;
              else po.hiddenFromPlayers = !po.hiddenFromPlayers;
              changed = true;
            }
            if (changed) {
              sendSyncAction({ action: 'paint:sync', paintObjects });
              draw();
            }
          } else if (objType === 'token') {
            for (const tok of tokens) {
              if (isPcToken(tok)) continue;
              const matches =
                eff.targetObjectId !== null && eff.targetObjectId !== undefined
                  ? tok.id === eff.targetObjectId
                  : isPointInAutomationShape(tok.x, tok.y, auto.shape) ||
                    Math.hypot(tok.x - origin.x, tok.y - origin.y) <=
                      defaultRadiusPx * 1.5;
              if (!matches) continue;
              const nextHidden =
                act === 'reveal'
                  ? false
                  : act === 'hide'
                  ? true
                  : !tok.hidden;
              tok.hidden = nextHidden;
              sendSyncAction({
                action: 'token:hidden',
                id: tok.id,
                hidden: nextHidden,
              });
            }
            draw();
          } else if (objType === 'map-object') {
            let targets =
              eff.targetObjectId !== null && eff.targetObjectId !== undefined
                ? mapObjects.filter((o) => o.id === eff.targetObjectId)
                : [];
            if (targets.length === 0 && (eff.targetObjectId === null || eff.targetObjectId === undefined)) {
              // Fall back to nearest map object within range of the automation zone
              let nearest = null as (typeof mapObjects)[number] | null;
              let bestDist = Math.max(grid.size * 1.5, defaultRadiusPx * 1.5);
              for (const o of mapObjects) {
                const d = Math.hypot(o.x - origin.x, o.y - origin.y);
                if (d <= bestDist) {
                  bestDist = d;
                  nearest = o;
                }
              }
              if (nearest) targets = [nearest];
            }
            if (targets.length > 0) {
              for (const obj of targets) {
                const nextHidden =
                  act === 'reveal'
                    ? false
                    : act === 'hide'
                    ? true
                    : !obj.hidden;
                const wasHidden = Boolean(obj.hidden);
                obj.hidden = nextHidden;
                if (wasHidden && !nextHidden && obj.mediaKind === 'video') {
                  restartMapObjectVideo(obj.assetUrl);
                }
              }
              syncMapObjectsToServer();
              engineCallbacks.onObjectsChanged?.();
              draw();
            }
          }
          break;
        }

        case 'handout': {
          const hPayload = {
            eventKind: 'handout',
            title: eff.handoutTitle || auto.name || 'GM Handout',
            text: eff.handoutText,
            imageUrl: eff.handoutImageUrl,
            audience: eff.audience || 'all',
            triggeringUserId: trigUserId,
          };
          handleIncomingAutomationEvent(hPayload);
          sendSyncAction({ action: 'automation:event', payload: hPayload });
          break;
        }

        case 'codex': {
          const query = (eff.codexQuery || '').trim();
          if (!query) break;
          const cPayload = {
            eventKind: 'codex',
            query,
            audience: eff.audience || 'all',
            triggeringUserId: trigUserId,
          };
          handleIncomingAutomationEvent(cPayload);
          sendSyncAction({ action: 'automation:event', payload: cPayload });
          break;
        }

        case 'chat-damage': {
          void (async () => {
            const msgParts: string[] = [];
            if (eff.chatMessage?.trim()) {
              msgParts.push(eff.chatMessage.trim());
            }

            let dmgAmount = 0;
            if (eff.damageDice?.trim()) {
              const rolled = rollSimpleDiceExpr(eff.damageDice.trim());
              const halfOnSave =
                Boolean(auto.trigger.check?.halfDamageOnSuccess) &&
                context.checkPassed === true;
              dmgAmount = halfOnSave
                ? Math.floor(rolled.total / 2)
                : rolled.total;
              const typeStr = eff.damageType?.trim()
                ? ` ${eff.damageType.trim()}`
                : '';
              msgParts.push(
                `[${eff.damageDice.trim()} = ${rolled.breakdown} -> ${dmgAmount}${typeStr} damage${halfOnSave ? ' (halved on save)' : ''}]`
              );
            }

            if (
              eff.applyDamageToToken &&
              dmgAmount > 0 &&
              trigTok?.characterId
            ) {
              const char = characterCacheById.get(trigTok.characterId);
              if (char) {
                char.hp.current = Math.max(
                  -char.hp.max,
                  (char.hp.current ?? char.hp.max) - dmgAmount
                );
                saveAndRefreshOpenCharacter(char);
                await api.updateCharacter(char.id, char).catch(() => {});
                msgParts.push(
                  `(${trigTok.label} HP: ${char.hp.current}/${char.hp.max})`
                );
              }
            }

            if (msgParts.length > 0) {
              await api
                .sendChat(msgParts.join(' '), `⚡ ${auto.name}`)
                .catch(() => {});
              void engineCallbacks.onRefreshChat?.();
            }
          })();
          break;
        }

        case 'lighting-fog': {
          const lAct = eff.lightingAction || 'toggle-light';
          if (
            lAct === 'toggle-light' ||
            lAct === 'enable-light' ||
            lAct === 'disable-light'
          ) {
            let changed = false;
            for (const l of lights) {
              const pos = resolveLightPosition(l);
              const matches =
                eff.targetLightId !== null && eff.targetLightId !== undefined
                  ? l.id === eff.targetLightId
                  : isPointInAutomationShape(pos.x, pos.y, auto.shape) ||
                    Math.hypot(pos.x - origin.x, pos.y - origin.y) <=
                      defaultRadiusPx * 1.5;
              if (!matches) continue;
              l.enabled =
                lAct === 'enable-light'
                  ? true
                  : lAct === 'disable-light'
                  ? false
                  : !l.enabled;
              changed = true;
            }
            if (changed) {
              invalidateLosCache();
              sendSyncAction({ action: 'lights:sync', lights });
              draw();
            }
          } else if (lAct === 'set-ambient' && eff.ambientLevel) {
            lighting.enabled = true;
            lighting.ambient = eff.ambientLevel;
            invalidateLosCache();
            sendSyncAction({
              action: 'lighting:update',
              lighting: {
                enabled: lighting.enabled,
                ambient: lighting.ambient,
              },
            });
            draw();
          } else if (lAct === 'reveal-fog' || lAct === 'cover-fog') {
            fogCtx.save();
            fogCtx.globalCompositeOperation =
              lAct === 'reveal-fog' ? 'destination-out' : 'source-over';
            fogCtx.fillStyle = '#030407';
            if (auto.shape.kind === 'rect') {
              fogCtx.fillRect(
                auto.shape.x,
                auto.shape.y,
                auto.shape.w,
                auto.shape.h
              );
            } else {
              fogCtx.beginPath();
              fogCtx.arc(origin.x, origin.y, defaultRadiusPx, 0, Math.PI * 2);
              fogCtx.fill();
            }
            fogCtx.restore();
            runtime.fogDirty = true;
            scheduleSave();
            draw();
          }
          break;
        }

        case 'teleport': {
          if (
            trigTok &&
            typeof eff.teleportX === 'number' &&
            typeof eff.teleportY === 'number'
          ) {
            trigTok.x = eff.teleportX;
            trigTok.y = eff.teleportY;
            snapToGrid(trigTok);
            invalidateLosCache();
            forceFogRevealResync();
            sendTokenMoveDelta(trigTok.id, trigTok.x, trigTok.y, false);
            draw();
          }
          break;
        }

        case 'camera-shake': {
          const shakePayload = {
            eventKind: 'camera-shake',
            x: origin.x,
            y: origin.y,
            panCamera: Boolean(eff.panCamera),
            intensity: eff.shakeIntensity ?? 8,
            durationMs: eff.shakeDurationMs ?? 380,
          };
          handleIncomingAutomationEvent(shakePayload);
          sendSyncAction({
            action: 'automation:event',
            payload: shakePayload,
          });
          break;
        }

        case 'chain-automation': {
          if (
            eff.chainAutomationId === null ||
            eff.chainAutomationId === undefined
          ) {
            break;
          }
          const targetAuto = automations.find(
            (a) => a.id === eff.chainAutomationId
          );
          if (!targetAuto || targetAuto.id === auto.id) break;
          const cAct = eff.chainAction || 'fire';
          if (cAct === 'enable') {
            targetAuto.enabled = true;
            syncAutomationsToServer();
          } else if (cAct === 'disable') {
            targetAuto.enabled = false;
            syncAutomationsToServer();
          } else if (cAct === 'toggle') {
            targetAuto.enabled = !targetAuto.enabled;
            syncAutomationsToServer();
          } else if (cAct === 'reset') {
            targetAuto.fired = false;
            targetAuto.disarmed = false;
            targetAuto.enabled = true;
            syncAutomationsToServer();
          } else if (cAct === 'disarm') {
            targetAuto.disarmed = true;
            syncAutomationsToServer();
          } else if (cAct === 'arm') {
            targetAuto.disarmed = false;
            syncAutomationsToServer();
          } else if (cAct === 'fire') {
            triggerAutomationNow(targetAuto, trigTok, depth + 1);
          }
          break;
        }
      }
    };

    if (delay > 0) {
      setTimeout(runOne, delay);
    } else {
      runOne();
    }
  }
}

// --- 7. Core Trigger Dispatcher ---

export function triggerAutomationNow(
  auto: SceneAutomation,
  triggeringToken: Token | null = null,
  chainDepth = 0
): void {
  if (auto.firingMode === 'one-shot') {
    auto.fired = true;
  } else if (auto.firingMode === 'per-turn') {
    const turnKey = `${auto.id}:${triggeringToken?.id ?? 0}`;
    firedThisTurnSet.add(turnKey);
  }
  syncAutomationsToServer();

  const chk = auto.trigger.check;
  if (chk && chk.enabled) {
    const tokenLabel = triggeringToken?.label || 'Party';
    const { label: checkLabel, bonus } = resolveTokenCheckBonus(
      triggeringToken,
      chk.checkType
    );

    if (chk.rollMode === 'prompt') {
      const targetUserId = triggeringToken?.ownerId ?? null;
      const forPcToken = triggeringToken ? isPcToken(triggeringToken) : true;
      const myId = runtime.currentUser?.id ?? null;
      const isGm = runtime.currentUser?.role === 'gm';

      if (
        (forPcToken && !isGm) ||
        (targetUserId !== null && myId === targetUserId) ||
        (targetUserId === null && isGm)
      ) {
        openInteractiveCheckPrompt({
          automationId: auto.id,
          automationName: auto.name,
          tokenId: triggeringToken?.id ?? null,
          tokenLabel,
          check: chk,
        });
      } else {
        sendSyncAction({
          action: 'automation:event',
          payload: {
            eventKind: 'prompt-check',
            targetUserId,
            forPcToken,
            automationId: auto.id,
            automationName: auto.name,
            tokenId: triggeringToken?.id ?? null,
            tokenLabel,
            check: chk,
          },
        });
      }
      return;
    }

    if (chk.rollMode === 'secret-gm') {
      const d20 = Math.floor(Math.random() * 20) + 1;
      const total = d20 + bonus;
      const passed = total >= chk.dc;
      if (runtime.currentUser?.role === 'gm') {
        showGmSecretToast(
          `Secret ${checkLabel} (${tokenLabel}): ${d20}${formatSigned(bonus)} = ${total} vs DC ${chk.dc} — ${passed ? 'SUCCESS' : 'FAIL'}`
        );
      }
      resolveAutomationCheckOutcome(auto, triggeringToken, passed, total);
      return;
    }

    // public-auto: use the server-rolled chat result so chat and trap outcome always match
    const modExpr =
      bonus === 0 ? '' : bonus > 0 ? ` + ${bonus}` : ` - ${Math.abs(bonus)}`;
    void api
      .sendChat(`/roll 1d20${modExpr}`, `${tokenLabel} (${checkLabel})`)
      .then((chatResp) => {
        void engineCallbacks.onRefreshChat?.();
        const m = chatResp?.message?.rollResult?.match(/->\s*(-?\d+)\s*$/);
        const total = m
          ? Number(m[1])
          : Math.floor(Math.random() * 20) + 1 + bonus;
        resolveAutomationCheckOutcome(
          auto,
          triggeringToken,
          total >= chk.dc,
          total
        );
      })
      .catch(() => {
        const total = Math.floor(Math.random() * 20) + 1 + bonus;
        resolveAutomationCheckOutcome(
          auto,
          triggeringToken,
          total >= chk.dc,
          total
        );
      });
    return;
  }

  executeAutomationEffects(auto, auto.effects, {
    triggeringToken,
    chainDepth,
  });
}

function canAutomationFire(
  auto: SceneAutomation,
  token: Token | null
): boolean {
  if (!auto.enabled || auto.disarmed) return false;
  if (auto.firingMode === 'one-shot' && auto.fired) return false;

  const cooldownKey = `${auto.id}:${token?.id ?? 0}`;
  if (auto.firingMode === 'per-turn' && firedThisTurnSet.has(cooldownKey)) {
    return false;
  }

  const now = performance.now();
  const lastTime = recentTriggerTimestamps.get(cooldownKey) ?? 0;
  if (now - lastTime < 900) return false;

  recentTriggerTimestamps.set(cooldownKey, now);
  return true;
}

/**
 * Evaluates Touch (path-overlap) and Proximity/LoS triggers when a token moves.
 * Returns true if movement was interrupted by a trap.
 */
export function evaluateTokenMoveAutomations(
  token: Token,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  pointerId?: number
): boolean {
  if (Math.hypot(toX - fromX, toY - fromY) < 2) return false;

  for (const auto of automations) {
    if (!auto.enabled || auto.disarmed) continue;
    if (auto.firingMode === 'one-shot' && auto.fired) continue;
    if (!matchesTargetFilter(token, auto.trigger.targetFilter ?? 'pcs')) {
      continue;
    }

    if (auto.trigger.type === 'touch') {
      const mode = auto.trigger.touchMode || 'enter';
      const cross = doesSegmentCrossAutomationShape(
        fromX,
        fromY,
        toX,
        toY,
        auto.shape,
        mode
      );
      if (cross.hit && canAutomationFire(auto, token)) {
        if (auto.trigger.interruptMovement) {
          token.x = cross.hitPoint.x;
          token.y = cross.hitPoint.y;
          snapToGrid(token);
          if (pointerId !== undefined) {
            activeDrags.delete(pointerId);
          }
          invalidateLosCache();
          forceFogRevealResync();
          sendTokenMoveDelta(token.id, token.x, token.y, false);
        }
        triggerAutomationNow(auto, token);
        if (auto.trigger.interruptMovement) {
          return true;
        }
      }
    } else if (auto.trigger.type === 'proximity-los') {
      const origin = resolveAutomationOrigin(auto.shape);
      const proxFt = auto.trigger.proximityFt ?? 15;
      const distPx = Math.hypot(toX - origin.x, toY - origin.y);
      if (distPx <= feetToWorldPx(proxFt)) {
        const hasLos =
          auto.trigger.requireLos === false ||
          isWorldPointSeenByParty(origin.x, origin.y);
        if (hasLos && canAutomationFire(auto, token)) {
          triggerAutomationNow(auto, token);
        }
      }
    }
  }

  return false;
}

/**
 * Evaluates Door-Interaction triggers when a player or GM clicks a door.
 * Returns true if the automation blocks the door from opening directly.
 */
export function evaluateDoorInteractionAutomations(
  door: WallSegment
): boolean {
  const selTok =
    runtime.selectedTokenId !== null
      ? tokens.find((t) => t.id === runtime.selectedTokenId) ?? null
      : tokens.find((t) => isPcToken(t)) ?? null;

  const doorMidX = (door.x1 + door.x2) / 2;
  const doorMidY = (door.y1 + door.y2) / 2;
  let blocked = false;

  for (const auto of automations) {
    if (!auto.enabled || auto.disarmed) continue;
    if (auto.firingMode === 'one-shot' && auto.fired) continue;
    if (auto.trigger.type !== 'door-interact') continue;

    const matchesDoor =
      (auto.trigger.doorId !== null &&
        auto.trigger.doorId !== undefined &&
        auto.trigger.doorId === door.id) ||
      (auto.shape.kind === 'attached' &&
        auto.shape.targetType === 'door' &&
        auto.shape.targetId === door.id) ||
      isPointInAutomationShape(doorMidX, doorMidY, auto.shape);

    if (!matchesDoor) continue;
    if (canAutomationFire(auto, selTok)) {
      if (auto.trigger.blockDoorOpen && !door.open) {
        blocked = true;
      }
      triggerAutomationNow(auto, selTok);
    }
  }

  return blocked;
}

/**
 * Evaluates Combat Turn / Round triggers when advancing turns in Combat panel.
 */
export function evaluateCombatTurnAutomations(
  timing: 'turn-start' | 'turn-end' | 'round-start',
  activeTokens: Token[]
): void {
  if (timing === 'turn-start' || timing === 'round-start') {
    resetPerTurnAutomationCooldowns();
  }

  for (const auto of automations) {
    if (!auto.enabled || auto.disarmed) continue;
    if (auto.firingMode === 'one-shot' && auto.fired) continue;
    if (auto.trigger.type !== 'combat-turn') continue;
    const autoTiming = auto.trigger.turnTiming || 'turn-start';
    if (autoTiming !== timing) continue;

    if (timing === 'round-start') {
      if (canAutomationFire(auto, activeTokens[0] ?? null)) {
        triggerAutomationNow(auto, activeTokens[0] ?? null);
      }
      continue;
    }

    for (const tok of activeTokens) {
      if (!matchesTargetFilter(tok, auto.trigger.targetFilter ?? 'all')) {
        continue;
      }
      if (
        isPointInAutomationShape(tok.x, tok.y, auto.shape) &&
        canAutomationFire(auto, tok)
      ) {
        triggerAutomationNow(auto, tok);
      }
    }
  }
}
