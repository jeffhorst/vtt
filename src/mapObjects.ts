import {
  grid,
  isEffectiveGmMapView,
  mapObjects,
  runtime,
} from './state';
import { sendSyncAction } from './sync';
import type { MapObject } from './types';

interface DualVideoEntry {
  url: string;
  blobUrl: string | null;
  players: [HTMLVideoElement, HTMLVideoElement];
  activeIdx: 0 | 1;
  transitioning: boolean;
  transitionStartMs: number;
  overlapSec: number;
  bufferCanvas: HTMLCanvasElement;
  bufferCtx: CanvasRenderingContext2D;
  hasFrame: boolean;
}

const imageCache = new Map<string, HTMLImageElement>();
const videoCache = new Map<string, DualVideoEntry>();
let onMediaReadyDraw: (() => void) | null = null;
let videoLoopRaf: number | null = null;

export function setMapObjectRedrawCallback(fn: () => void): void {
  onMediaReadyDraw = fn;
}

export function pruneUnusedMapObjectMedia(activeUrls: string[]): void {
  const keep = new Set(activeUrls);
  for (const [url, entry] of Array.from(videoCache.entries())) {
    if (keep.has(url)) continue;
    for (const v of entry.players) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
        v.remove();
      } catch {
        // ignore cleanup errors
      }
    }
    if (entry.blobUrl) {
      URL.revokeObjectURL(entry.blobUrl);
      entry.blobUrl = null;
    }
    entry.bufferCanvas.width = 0;
    entry.bufferCanvas.height = 0;
    videoCache.delete(url);
  }
  for (const url of Array.from(imageCache.keys())) {
    if (!keep.has(url)) {
      imageCache.delete(url);
    }
  }
}

function ensureVideoLoop(): void {
  if (videoLoopRaf !== null) return;
  const tick = () => {
    const hasActiveVideo = mapObjects.some(
      (o) =>
        o.mediaKind === 'video' &&
        (!o.hidden || isEffectiveGmMapView()) &&
        videoCache.has(o.assetUrl)
    );
    if (!hasActiveVideo) {
      videoLoopRaf = null;
      return;
    }
    if (!document.hidden) {
      onMediaReadyDraw?.();
    }
    videoLoopRaf = requestAnimationFrame(tick);
  };
  videoLoopRaf = requestAnimationFrame(tick);
}

function isExternalMediaUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    return new URL(url).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function getOrLoadImage(url: string): HTMLImageElement {
  let img = imageCache.get(url);
  if (!img) {
    img = new Image();
    if (isExternalMediaUrl(url)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      onMediaReadyDraw?.();
    };
    img.src = url;
    imageCache.set(url, img);
  }
  return img;
}

function createHiddenObjectVideoElement(crossOrigin: boolean): HTMLVideoElement {
  const vid = document.createElement('video');
  if (crossOrigin) vid.crossOrigin = 'anonymous';
  vid.muted = true;
  vid.loop = false;
  vid.playsInline = true;
  vid.preload = 'auto';
  // Keep inside viewport bounds with near-zero opacity so Chromium never throttles or evicts the hardware video decoder
  vid.style.position = 'fixed';
  vid.style.left = '0px';
  vid.style.top = '0px';
  vid.style.width = '2px';
  vid.style.height = '2px';
  vid.style.opacity = '0.001';
  vid.style.zIndex = '-1';
  vid.style.pointerEvents = 'none';
  if (document.body) {
    document.body.appendChild(vid);
  }
  return vid;
}

function getTrimStart(dur: number): number {
  return Number.isFinite(dur) && dur > 0.6 ? Math.min(0.05, dur * 0.03) : 0;
}

function getTrimEnd(dur: number): number {
  return Number.isFinite(dur) && dur > 0.8 ? Math.min(0.15, dur * 0.08) : 0.05;
}

function getOverlapSec(dur: number): number {
  if (!Number.isFinite(dur) || dur <= 0.6) return 0.15;
  return Math.min(0.45, Math.max(0.2, dur * 0.12));
}

function parkStandbyAtStart(vid: HTMLVideoElement): void {
  vid.pause();
  const target = getTrimStart(vid.duration);
  try {
    vid.currentTime = target;
  } catch {
    // ignore before metadata loads
  }
}

function updateDualVideoBuffer(entry: DualVideoEntry): void {
  const active = entry.players[entry.activeIdx];
  const standbyIdx: 0 | 1 = entry.activeIdx === 0 ? 1 : 0;
  const standby = entry.players[standbyIdx];

  const vw = active.videoWidth || standby.videoWidth;
  const vh = active.videoHeight || standby.videoHeight;
  if (vw <= 0 || vh <= 0) return;

  if (entry.bufferCanvas.width !== vw || entry.bufferCanvas.height !== vh) {
    entry.bufferCanvas.width = vw;
    entry.bufferCanvas.height = vh;
  }

  const dur = active.duration;
  const trimEnd = getTrimEnd(dur);
  const overlapSec = getOverlapSec(dur);
  const triggerAt = Number.isFinite(dur) && dur > 0 ? dur - trimEnd - overlapSec : Infinity;

  // Start overlapping the pre-decoded standby player before active reaches EOF
  if (
    !entry.transitioning &&
    Number.isFinite(dur) &&
    dur > 0.4 &&
    (active.currentTime >= triggerAt || active.ended)
  ) {
    entry.transitioning = true;
    entry.overlapSec = overlapSec;
    entry.transitionStartMs = performance.now();
    const startPos = getTrimStart(dur);
    if (Math.abs(standby.currentTime - startPos) > 0.15) {
      try {
        standby.currentTime = startPos;
      } catch {
        // ignore seek errors
      }
    }
    void standby.play().catch(() => {});
  }

  const ctx = entry.bufferCtx;

  if (entry.transitioning) {
    const standbyReady =
      standby.readyState >= 2 && !standby.seeking && standby.videoWidth > 0;
    const elapsedSec = (performance.now() - entry.transitionStartMs) / 1000;
    const rawT =
      entry.overlapSec > 0 ? Math.min(1, Math.max(0, elapsedSec / entry.overlapSec)) : 1;

    if (!standbyReady && !active.ended) {
      // Wait for standby to produce a valid frame while active keeps playing smoothly
      if (active.readyState >= 2 && !active.seeking) {
        ctx.clearRect(0, 0, vw, vh);
        ctx.globalAlpha = 1;
        ctx.drawImage(active, 0, 0, vw, vh);
        entry.hasFrame = true;
      }
      return;
    }

    if (rawT >= 1 || active.ended) {
      // Transition complete: promote standby to active, quietly reset old active off-screen
      if (standbyReady) {
        ctx.clearRect(0, 0, vw, vh);
        ctx.globalAlpha = 1;
        ctx.drawImage(standby, 0, 0, vw, vh);
        entry.hasFrame = true;
      }
      entry.activeIdx = standbyIdx;
      entry.transitioning = false;
      parkStandbyAtStart(active);
      return;
    }

    // Equal-power crossfade keeps combined alpha near 1.0 (~0.91 at midpoint vs 0.75 linear)
    const alphaA = Math.cos(rawT * Math.PI * 0.5);
    const alphaB = Math.sin(rawT * Math.PI * 0.5);
    ctx.save();
    ctx.clearRect(0, 0, vw, vh);
    ctx.globalCompositeOperation = 'source-over';
    if (active.readyState >= 2 && !active.seeking) {
      ctx.globalAlpha = alphaA;
      ctx.drawImage(active, 0, 0, vw, vh);
    }
    if (standbyReady) {
      ctx.globalAlpha = alphaB;
      ctx.drawImage(standby, 0, 0, vw, vh);
    }
    ctx.restore();
    entry.hasFrame = true;
    return;
  }

  // Normal steady-state playback: keep active playing and blit clean frame
  if (active.paused && !active.seeking && !active.ended) {
    void active.play().catch(() => {});
  }
  if (active.readyState >= 2 && !active.seeking) {
    ctx.clearRect(0, 0, vw, vh);
    ctx.globalAlpha = 1;
    ctx.drawImage(active, 0, 0, vw, vh);
    entry.hasFrame = true;
  }
}

function getOrLoadVideo(url: string): DualVideoEntry {
  let entry = videoCache.get(url);
  if (!entry) {
    const external = isExternalMediaUrl(url);
    const v0 = createHiddenObjectVideoElement(external);
    const v1 = createHiddenObjectVideoElement(external);
    const bufferCanvas = document.createElement('canvas');
    const bufferCtx = bufferCanvas.getContext('2d')!;
    entry = {
      url,
      blobUrl: null,
      players: [v0, v1],
      activeIdx: 0,
      transitioning: false,
      transitionStartMs: 0,
      overlapSec: 0.45,
      bufferCanvas,
      bufferCtx,
      hasFrame: false,
    };

    const startPlayersWithSrc = (mediaSrc: string) => {
      v0.src = mediaSrc;
      v1.src = mediaSrc;
      v0.addEventListener(
        'loadeddata',
        () => {
          const startPos = getTrimStart(v0.duration);
          if (startPos > 0) {
            try {
              v0.currentTime = startPos;
            } catch {
              // ignore
            }
          }
          void v0.play().catch(() => {});
          ensureVideoLoop();
          onMediaReadyDraw?.();
        },
        { once: true }
      );
      v1.addEventListener(
        'loadeddata',
        () => {
          // Pre-decode standby at start so it is immediately ready when active wraps
          parkStandbyAtStart(v1);
        },
        { once: true }
      );
      v0.load();
      v1.load();
    };

    // Fetch same-origin videos once into an in-memory Blob URL so seeks & loops are instant with zero HTTP Range stalls
    if (!external) {
      void fetch(url, { credentials: 'same-origin' })
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))))
        .then((blob) => {
          const objUrl = URL.createObjectURL(blob);
          entry!.blobUrl = objUrl;
          startPlayersWithSrc(objUrl);
        })
        .catch(() => {
          startPlayersWithSrc(url);
        });
    } else {
      startPlayersWithSrc(url);
    }

    videoCache.set(url, entry);
  }
  ensureVideoLoop();
  return entry;
}

export function drawMapObjects(ctx: CanvasRenderingContext2D): void {
  if (mapObjects.length === 0) return;
  const isGm = isEffectiveGmMapView();
  const updatedUrls = new Set<string>();

  for (const obj of mapObjects) {
    if (obj.hidden && !isGm) continue;
    const baseOpacity =
      typeof obj.opacity === 'number'
        ? Math.max(0.05, Math.min(1, obj.opacity))
        : 1;
    const alpha = obj.hidden && isGm ? baseOpacity * 0.45 : baseOpacity;

    ctx.save();
    ctx.translate(obj.x, obj.y);
    if (obj.rotation) ctx.rotate(obj.rotation);
    ctx.globalAlpha = alpha;

    if (obj.mediaKind === 'video') {
      const entry = getOrLoadVideo(obj.assetUrl);
      if (!updatedUrls.has(obj.assetUrl)) {
        updateDualVideoBuffer(entry);
        updatedUrls.add(obj.assetUrl);
      }
      if (
        entry.hasFrame &&
        entry.bufferCanvas.width > 0 &&
        entry.bufferCanvas.height > 0
      ) {
        ctx.drawImage(entry.bufferCanvas, -obj.w / 2, -obj.h / 2, obj.w, obj.h);
      } else {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
        ctx.fillRect(-obj.w / 2, -obj.h / 2, obj.w, obj.h);
      }
    } else {
      const img = getOrLoadImage(obj.assetUrl);
      if (img.complete && img.naturalWidth > 0) {
        ctx.drawImage(img, -obj.w / 2, -obj.h / 2, obj.w, obj.h);
      } else {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
        ctx.fillRect(-obj.w / 2, -obj.h / 2, obj.w, obj.h);
      }
    }

    ctx.restore();
  }
}

export function findMapObjectAt(wx: number, wy: number): MapObject | null {
  if (!isEffectiveGmMapView()) return null;
  for (let i = mapObjects.length - 1; i >= 0; i--) {
    const obj = mapObjects[i];
    const dx = wx - obj.x;
    const dy = wy - obj.y;
    const cos = Math.cos(-(obj.rotation || 0));
    const sin = Math.sin(-(obj.rotation || 0));
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    if (Math.abs(lx) <= obj.w / 2 && Math.abs(ly) <= obj.h / 2) {
      return obj;
    }
  }
  return null;
}

export function syncMapObjectsToServer(): void {
  sendSyncAction({ action: 'objects:sync', mapObjects });
}

export function restartMapObjectVideo(assetUrl: string): void {
  const entry = videoCache.get(assetUrl);
  if (entry) {
    entry.transitioning = false;
    entry.activeIdx = 0;
    const [v0, v1] = entry.players;
    parkStandbyAtStart(v1);
    try {
      v0.currentTime = getTrimStart(v0.duration);
    } catch {
      // ignore before metadata loads
    }
    void v0.play().catch(() => {});
  }
}

export function placeMapObjectAt(
  spec: {
    name: string;
    assetUrl: string;
    mediaKind: 'image' | 'video';
    handoutId?: number | null;
  },
  wx: number,
  wy: number
): MapObject {
  const defaultSpan = Math.max(64, grid.size * 2);
  const obj: MapObject = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    name: spec.name,
    assetUrl: spec.assetUrl,
    mediaKind: spec.mediaKind,
    handoutId: spec.handoutId ?? null,
    x: Math.round(wx * 10) / 10,
    y: Math.round(wy * 10) / 10,
    w: defaultSpan,
    h: defaultSpan,
    rotation: 0,
    opacity: 1,
    hidden: false,
    locked: false,
  };

  // Match natural aspect ratio once media metadata is ready
  const fitAspect = (nw: number, nh: number) => {
    if (nw <= 0 || nh <= 0) return;
    const aspect = nw / nh;
    if (aspect >= 1) {
      obj.w = Math.round(defaultSpan);
      obj.h = Math.max(24, Math.round(defaultSpan / aspect));
    } else {
      obj.h = Math.round(defaultSpan);
      obj.w = Math.max(24, Math.round(defaultSpan * aspect));
    }
    syncMapObjectsToServer();
    onMediaReadyDraw?.();
  };

  if (spec.mediaKind === 'video') {
    const entry = getOrLoadVideo(spec.assetUrl);
    const vid = entry.players[0];
    if (vid.videoWidth > 0 && vid.videoHeight > 0) {
      fitAspect(vid.videoWidth, vid.videoHeight);
    } else {
      vid.addEventListener(
        'loadedmetadata',
        () => fitAspect(vid.videoWidth, vid.videoHeight),
        { once: true }
      );
    }
  } else {
    const img = getOrLoadImage(spec.assetUrl);
    if (img.complete && img.naturalWidth > 0) {
      fitAspect(img.naturalWidth, img.naturalHeight);
    } else {
      img.addEventListener(
        'load',
        () => fitAspect(img.naturalWidth, img.naturalHeight),
        { once: true }
      );
    }
  }

  mapObjects.push(obj);
  runtime.selectedMapObjectId = obj.id;
  runtime.selectedTokenId = null;
  runtime.selectedPaintObjectId = null;
  runtime.selectedWallId = null;
  runtime.selectedLightId = null;
  runtime.selectedAutomationId = null;
  syncMapObjectsToServer();
  onMediaReadyDraw?.();
  return obj;
}

let copiedMapObject: MapObject | null = null;
let mapObjectPasteCount = 0;

export function copySelectedMapObject(): boolean {
  if (!isEffectiveGmMapView() || runtime.selectedMapObjectId === null) {
    return false;
  }
  const obj = mapObjects.find((o) => o.id === runtime.selectedMapObjectId);
  if (!obj) return false;
  copiedMapObject = { ...obj };
  mapObjectPasteCount = 0;
  return true;
}

export function pasteMapObject(): MapObject | null {
  if (!isEffectiveGmMapView() || !copiedMapObject) {
    return null;
  }
  mapObjectPasteCount += 1;
  const step = Math.max(20, Math.round(grid.size * 0.4));
  const offset = step * mapObjectPasteCount;
  const clone: MapObject = {
    ...copiedMapObject,
    id: Date.now() + Math.floor(Math.random() * 10000),
    x: Math.round((copiedMapObject.x + offset) * 10) / 10,
    y: Math.round((copiedMapObject.y + offset) * 10) / 10,
    locked: false,
  };
  mapObjects.push(clone);
  runtime.selectedMapObjectId = clone.id;
  runtime.selectedTokenId = null;
  runtime.selectedPaintObjectId = null;
  runtime.selectedWallId = null;
  runtime.selectedLightId = null;
  runtime.selectedAutomationId = null;
  syncMapObjectsToServer();
  onMediaReadyDraw?.();
  return clone;
}
