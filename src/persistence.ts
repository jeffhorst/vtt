import { api } from './api';
import { preloadAutomationVfxMedia } from './automations/automationEngine';
import { loadPaintObjectsLocal, resetPaintHistory } from './paint/paintEngine';
import { pruneUnusedMapObjectMedia } from './mapObjects';
import {
  draw,
  forceFogRevealResync,
  invalidateLosCache,
  setOnFogRevealedCallback,
} from './renderer';
import { normalizeLoadedWallGroups } from './wallTools';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  activeVfx,
  automations,
  camera,
  clearMapMedia,
  combatState,
  fog,
  fogCanvas,
  fogCtx,
  getActiveMapDimensions,
  getActiveMapSource,
  grid,
  initFogCanvas,
  initPaintCanvas,
  isEffectiveGmMapView,
  isPcToken,
  lighting,
  lights,
  los,
  mapBufferCanvas,
  mapBufferCtx,
  mapObjects,
  mapTailSnapshotCanvas,
  mapTailSnapshotCtx,
  paintCanvas,
  paintCtx,
  paintObjects,
  runtime,
  tokens,
  walls,
} from './state';
import type { CameraState, SceneData } from './types';

let blobSaveTimer: ReturnType<typeof setTimeout> | undefined;
interface StoredSceneCamera extends CameraState {
  cx?: number;
  cy?: number;
}

const sceneCameraCache = new Map<number, StoredSceneCamera>();
let onSceneChangedHook: ((sceneChanged: boolean) => void) | null = null;

const MAX_CACHED_MAPS = 6;
const mapBlobCache = new Map<number, Blob>();
const inFlightMapFetches = new Map<number, Promise<Blob | null>>();
let inFlightApply: { sceneId: number; promise: Promise<void> } | null = null;
let applySeq = 0;

function touchMapCache(sceneId: number, blob: Blob): void {
  if (mapBlobCache.has(sceneId)) {
    mapBlobCache.delete(sceneId);
  }
  mapBlobCache.set(sceneId, blob);
  while (mapBlobCache.size > MAX_CACHED_MAPS) {
    const oldestKey = mapBlobCache.keys().next().value;
    if (oldestKey === undefined) break;
    mapBlobCache.delete(oldestKey);
  }
}

async function getCachedOrFetchMapBlob(sceneId: number): Promise<Blob | null> {
  const cached = mapBlobCache.get(sceneId);
  if (cached) {
    touchMapCache(sceneId, cached);
    return cached;
  }

  const existing = inFlightMapFetches.get(sceneId);
  if (existing) return existing;

  const p = api
    .fetchSceneMapBlob(sceneId)
    .then((blob) => {
      if (blob) touchMapCache(sceneId, blob);
      return blob;
    })
    .finally(() => {
      inFlightMapFetches.delete(sceneId);
    });

  inFlightMapFetches.set(sceneId, p);
  return p;
}

export function prefetchSceneMap(sceneId: number): void {
  if (mapBlobCache.has(sceneId) || inFlightMapFetches.has(sceneId)) return;
  void getCachedOrFetchMapBlob(sceneId).catch(() => {});
}

export function clearMapCache(): void {
  mapBlobCache.clear();
}

export function setOnSceneChangedHook(
  fn: (sceneChanged: boolean) => void
): void {
  onSceneChangedHook = fn;
}

function getPlayerFocusTokens(): typeof tokens {
  const pcs = tokens.filter((t) => !t.hidden && isPcToken(t));
  if (pcs.length > 0) return pcs;
  return tokens.filter((t) => !t.hidden);
}

export function fitMapToViewport(): void {
  const dims = getActiveMapDimensions();
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w <= 0 || h <= 0) return;

  // For player/table views, frame the party's PC tokens so darkness/LoS/fog
  // never leaves the screen staring at an unlit corner of a large map.
  if (!isEffectiveGmMapView()) {
    const focusTokens = getPlayerFocusTokens();
    if (focusTokens.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const t of focusTokens) {
        minX = Math.min(minX, t.x);
        minY = Math.min(minY, t.y);
        maxX = Math.max(maxX, t.x);
        maxY = Math.max(maxY, t.y);
      }
      const pad = Math.max(grid.size * 7, 420);
      const spanW = Math.max(pad * 2, maxX - minX + pad * 2);
      const spanH = Math.max(pad * 2, maxY - minY + pad * 2);
      const scale = Math.min(w / spanW, h / spanH, 1.15);
      camera.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      camera.x = w / 2 - cx * camera.zoom;
      camera.y = h / 2 - cy * camera.zoom;
      return;
    }
  }

  if (dims && dims.width > 0 && dims.height > 0) {
    const scale = Math.min(w / dims.width, h / dims.height);
    camera.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    camera.x = (w - dims.width * camera.zoom) / 2;
    camera.y = (h - dims.height * camera.zoom) / 2;
  } else {
    camera.x = 0;
    camera.y = 0;
    camera.zoom = 1;
  }
}

export function isMapVisibleInViewport(
  dims: { width: number; height: number } | null = getActiveMapDimensions()
): boolean {
  if (!dims || dims.width <= 0 || dims.height <= 0) return true;
  if (
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return false;
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw <= 0 || vh <= 0) return true;

  // In player view with darkness/LoS/fog active, require at least one PC token
  // to be inside the viewport so we don't stare at a pitch-black corner.
  if (!isEffectiveGmMapView() && (lighting.enabled || los.enabled || fog.enabled)) {
    const focusTokens = getPlayerFocusTokens();
    if (focusTokens.length > 0) {
      const anyInView = focusTokens.some((t) => {
        const sx = t.x * camera.zoom + camera.x;
        const sy = t.y * camera.zoom + camera.y;
        return sx >= 0 && sx <= vw && sy >= 0 && sy <= vh;
      });
      if (!anyInView) return false;
    }
  }

  const mapLeft = camera.x;
  const mapTop = camera.y;
  const mapRight = camera.x + dims.width * camera.zoom;
  const mapBottom = camera.y + dims.height * camera.zoom;

  const interW = Math.max(0, Math.min(vw, mapRight) - Math.max(0, mapLeft));
  const interH = Math.max(0, Math.min(vh, mapBottom) - Math.max(0, mapTop));
  const interArea = interW * interH;
  if (interArea <= 0) return false;

  const viewArea = vw * vh;
  const mapArea = (mapRight - mapLeft) * (mapBottom - mapTop);
  return interArea >= viewArea * 0.12 || interArea >= mapArea * 0.15;
}

export function saveActiveSceneCamera(): void {
  if (runtime.activeSceneId === null) return;
  if (
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return;
  }
  const snap: StoredSceneCamera = {
    x: camera.x,
    y: camera.y,
    zoom: camera.zoom,
    cx: (window.innerWidth / 2 - camera.x) / camera.zoom,
    cy: (window.innerHeight / 2 - camera.y) / camera.zoom,
  };
  sceneCameraCache.set(runtime.activeSceneId, snap);
  try {
    localStorage.setItem(
      `vtt-scene-camera-${runtime.activeSceneId}`,
      JSON.stringify(snap)
    );
  } catch {
    // ignore storage errors
  }
}

function resolveStoredCamera(stored: StoredSceneCamera): CameraState {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, stored.zoom));
  if (
    typeof stored.cx === 'number' &&
    typeof stored.cy === 'number' &&
    Number.isFinite(stored.cx) &&
    Number.isFinite(stored.cy)
  ) {
    return {
      x: window.innerWidth / 2 - stored.cx * zoom,
      y: window.innerHeight / 2 - stored.cy * zoom,
      zoom,
    };
  }
  return { x: stored.x, y: stored.y, zoom };
}

function loadSavedSceneCamera(sceneId: number): CameraState | null {
  const cached = sceneCameraCache.get(sceneId);
  if (cached) return resolveStoredCamera(cached);
  try {
    const raw = localStorage.getItem(`vtt-scene-camera-${sceneId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSceneCamera>;
    if (
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      typeof parsed.zoom === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.zoom) &&
      parsed.zoom > 0
    ) {
      const snap: StoredSceneCamera = {
        x: parsed.x,
        y: parsed.y,
        zoom: parsed.zoom,
        ...(typeof parsed.cx === 'number' && Number.isFinite(parsed.cx)
          ? { cx: parsed.cx }
          : {}),
        ...(typeof parsed.cy === 'number' && Number.isFinite(parsed.cy)
          ? { cy: parsed.cy }
          : {}),
      };
      sceneCameraCache.set(sceneId, snap);
      return resolveStoredCamera(snap);
    }
  } catch {
    // ignore parse errors
  }
  return null;
}

function restoreFogBlob(blob: Blob | null | undefined): Promise<void> {
  if (!blob) return Promise.resolve();
  return new Promise((resolve) => {
    const fogUrl = URL.createObjectURL(blob);
    const fogImg = new Image();
    fogImg.onload = () => {
      const fw = fogImg.naturalWidth || fogImg.width;
      const fh = fogImg.naturalHeight || fogImg.height;
      // Ignore corrupt 1x1 fog blobs caused by CSS-sized WebP/GIF elements;
      // keep the full map dimensions and trigger a fresh dynamic fog reveal.
      if (fw < 64 || fh < 64) {
        const dims = getActiveMapDimensions();
        const targetW = dims && dims.width >= 64 ? dims.width : Math.max(2048, fogCanvas.width);
        const targetH = dims && dims.height >= 64 ? dims.height : Math.max(2048, fogCanvas.height);
        initFogCanvas(targetW, targetH, true);
        forceFogRevealResync();
        runtime.fogDirty = true;
        URL.revokeObjectURL(fogUrl);
        resolve();
        return;
      }
      const dims = getActiveMapDimensions();
      const targetW = dims && dims.width >= 64 ? dims.width : fw;
      const targetH = dims && dims.height >= 64 ? dims.height : fh;
      fogCanvas.width = targetW;
      fogCanvas.height = targetH;
      fogCtx.globalCompositeOperation = 'source-over';
      fogCtx.clearRect(0, 0, fogCanvas.width, fogCanvas.height);
      fogCtx.drawImage(fogImg, 0, 0, targetW, targetH);
      forceFogRevealResync();
      URL.revokeObjectURL(fogUrl);
      resolve();
    };
    fogImg.onerror = () => {
      URL.revokeObjectURL(fogUrl);
      resolve();
    };
    fogImg.src = fogUrl;
  });
}

function restorePaintBlob(blob: Blob | null | undefined): Promise<void> {
  if (!blob) return Promise.resolve();
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      paintCanvas.width = img.width;
      paintCanvas.height = img.height;
      paintCtx.globalCompositeOperation = 'source-over';
      paintCtx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
      paintCtx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      resolve();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    img.src = url;
  });
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (
      now: number,
      metadata: { mediaTime?: number; presentedFrames?: number }
    ) => void
  ) => number;
};

function createHiddenMapVideoElement(url: string): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.loop = false;
  video.playsInline = true;
  video.preload = 'auto';
  // Keep inside viewport bounds with near-zero opacity so Chromium never throttles or evicts the hardware video decoder
  video.style.position = 'fixed';
  video.style.left = '0px';
  video.style.top = '0px';
  video.style.width = '2px';
  video.style.height = '2px';
  video.style.opacity = '0.001';
  video.style.zIndex = '-1';
  video.style.pointerEvents = 'none';
  video.src = url;
  return video;
}

function attachSingleVideoSnapshotLoop(video: HTMLVideoElement): void {
  let awaitingPostSeekFrame = false;
  let postSeekFramesSeen = 0;
  let crossfadeStartMs: number | null = null;
  let hasCapturedFrame = false;

  const triggerSnapshotWrap = () => {
    if (video !== runtime.mapVideo || awaitingPostSeekFrame) return;
    if (
      hasCapturedFrame &&
      mapBufferCanvas.width > 0 &&
      mapBufferCanvas.height > 0
    ) {
      if (
        mapTailSnapshotCanvas.width !== mapBufferCanvas.width ||
        mapTailSnapshotCanvas.height !== mapBufferCanvas.height
      ) {
        mapTailSnapshotCanvas.width = mapBufferCanvas.width;
        mapTailSnapshotCanvas.height = mapBufferCanvas.height;
      }
      mapTailSnapshotCtx.clearRect(
        0,
        0,
        mapTailSnapshotCanvas.width,
        mapTailSnapshotCanvas.height
      );
      mapTailSnapshotCtx.drawImage(mapBufferCanvas, 0, 0);
    }
    awaitingPostSeekFrame = true;
    postSeekFramesSeen = 0;
    crossfadeStartMs = null;
    try {
      video.currentTime = 0.04;
    } catch {
      // ignore seek errors
    }
    if (video.paused) {
      void video.play().catch(() => {});
    }
  };

  const processDecodedVideoFrame = (mediaTime: number) => {
    if (video !== runtime.mapVideo) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw <= 0 || vh <= 0) return;

    if (mapBufferCanvas.width !== vw || mapBufferCanvas.height !== vh) {
      mapBufferCanvas.width = vw;
      mapBufferCanvas.height = vh;
      mapTailSnapshotCanvas.width = vw;
      mapTailSnapshotCanvas.height = vh;
    }

    const dur = video.duration;
    // Wrap 0.18s before EOF so we never hit trailing container black/flush frames
    if (
      !awaitingPostSeekFrame &&
      hasCapturedFrame &&
      Number.isFinite(dur) &&
      dur > 1.2 &&
      mediaTime >= dur - 0.18
    ) {
      triggerSnapshotWrap();
      return;
    }

    if (awaitingPostSeekFrame) {
      if (video.seeking || (Number.isFinite(dur) && mediaTime > 1.2)) {
        return;
      }
      postSeekFramesSeen += 1;
      // Wait until the 2nd post-seek decoded frame so the D3D11 hardware surface is guaranteed settled
      if (postSeekFramesSeen < 2) {
        return;
      }
      awaitingPostSeekFrame = false;
      crossfadeStartMs = performance.now();
    }

    if (video.seeking || video.readyState < 2) {
      return;
    }

    if (
      crossfadeStartMs !== null &&
      mapTailSnapshotCanvas.width > 0 &&
      mapTailSnapshotCanvas.height > 0
    ) {
      const fadeDurMs = Math.min(
        900,
        Math.max(300, (Number.isFinite(dur) ? dur : 5) * 150)
      );
      const elapsed = performance.now() - crossfadeStartMs;
      if (elapsed < fadeDurMs) {
        const t = Math.min(1, Math.max(0, elapsed / fadeDurMs));
        const blend = 0.5 - 0.5 * Math.cos(t * Math.PI);
        mapBufferCtx.save();
        mapBufferCtx.globalCompositeOperation = 'source-over';
        mapBufferCtx.globalAlpha = 1;
        mapBufferCtx.drawImage(mapTailSnapshotCanvas, 0, 0);
        mapBufferCtx.globalAlpha = blend;
        mapBufferCtx.drawImage(video, 0, 0);
        mapBufferCtx.restore();
      } else {
        crossfadeStartMs = null;
        mapBufferCtx.save();
        mapBufferCtx.globalCompositeOperation = 'source-over';
        mapBufferCtx.globalAlpha = 1;
        mapBufferCtx.drawImage(video, 0, 0);
        mapBufferCtx.restore();
      }
    } else {
      mapBufferCtx.save();
      mapBufferCtx.globalCompositeOperation = 'source-over';
      mapBufferCtx.globalAlpha = 1;
      mapBufferCtx.drawImage(video, 0, 0);
      mapBufferCtx.restore();
    }

    hasCapturedFrame = true;
    draw();
  };

  video.addEventListener('ended', () => {
    triggerSnapshotWrap();
  });

  video.addEventListener('timeupdate', () => {
    if (video !== runtime.mapVideo) return;
    const dur = video.duration;
    if (
      !awaitingPostSeekFrame &&
      hasCapturedFrame &&
      Number.isFinite(dur) &&
      dur > 1.2 &&
      video.currentTime >= dur - 0.18
    ) {
      triggerSnapshotWrap();
    }
  });

  const rvfcVideo = video as VideoWithRvfc;
  if (typeof rvfcVideo.requestVideoFrameCallback === 'function') {
    const onFrame = (
      _now: number,
      metadata: { mediaTime?: number; presentedFrames?: number }
    ) => {
      if (video !== runtime.mapVideo) return;
      const mediaTime =
        typeof metadata?.mediaTime === 'number'
          ? metadata.mediaTime
          : video.currentTime;
      processDecodedVideoFrame(mediaTime);
      if (video.paused && !video.seeking && !awaitingPostSeekFrame) {
        void video.play().catch(() => {});
      }
      rvfcVideo.requestVideoFrameCallback!(onFrame);
    };
    rvfcVideo.requestVideoFrameCallback(onFrame);
  } else {
    video.addEventListener('timeupdate', () => {
      processDecodedVideoFrame(video.currentTime);
    });
  }
}

export async function loadMapMediaFromBlob(
  blob: Blob
): Promise<{ width: number; height: number }> {
  const type = blob.type.toLowerCase();
  if (type.startsWith('video/')) {
    return new Promise((resolve, reject) => {
      clearMapMedia();
      const url = URL.createObjectURL(blob);
      const primary = createHiddenMapVideoElement(url);
      primary.autoplay = true;
      document.body.appendChild(primary);

      let settled = false;
      let loadTimeout: ReturnType<typeof setTimeout> | null = null;

      const finalizeVideo = () => {
        if (settled) return;
        settled = true;
        if (loadTimeout) {
          clearTimeout(loadTimeout);
          loadTimeout = null;
        }
        runtime.mapObjectUrl = url;
        runtime.mapVideo = primary;
        runtime.mapVideoStandby = null;
        runtime.mapBlob = blob;
        runtime.mapIsAnimated = true;

        const w = primary.videoWidth || 2048;
        const h = primary.videoHeight || 2048;
        mapBufferCanvas.width = w;
        mapBufferCanvas.height = h;
        mapTailSnapshotCanvas.width = w;
        mapTailSnapshotCanvas.height = h;
        mapBufferCtx.clearRect(0, 0, w, h);
        try {
          mapBufferCtx.drawImage(primary, 0, 0);
          mapTailSnapshotCtx.clearRect(0, 0, w, h);
          mapTailSnapshotCtx.drawImage(primary, 0, 0);
        } catch {
          // frame may not be decoded yet if settled via metadata/timeout
        }

        attachSingleVideoSnapshotLoop(primary);
        void primary.play().catch(() => {});
        resolve({ width: w, height: h });
      };

      primary.onloadeddata = finalizeVideo;
      primary.onloadedmetadata = () => {
        if (primary.videoWidth > 0 && primary.videoHeight > 0) {
          finalizeVideo();
        }
      };
      primary.onerror = () => {
        if (settled) return;
        settled = true;
        if (loadTimeout) {
          clearTimeout(loadTimeout);
          loadTimeout = null;
        }
        primary.remove();
        URL.revokeObjectURL(url);
        reject(new Error('Failed to decode map video'));
      };

      loadTimeout = setTimeout(() => {
        finalizeVideo();
      }, 4000);

      try {
        primary.load();
      } catch {
        // ignore load errors
      }
    });
  }

  let isAnimatedImg = false;
  if (type === 'image/webp' || type === 'image/gif') {
    try {
      const head = new Uint8Array(await blob.slice(0, 131072).arrayBuffer());
      if (type === 'image/webp' && head.length >= 16) {
        // Walk RIFF chunks properly: check VP8X animation flag (bit 0x02) or ANIM chunk header
        const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
        let offset = 12;
        while (offset + 8 <= head.length) {
          const c0 = head[offset];
          const c1 = head[offset + 1];
          const c2 = head[offset + 2];
          const c3 = head[offset + 3];
          const chunkSize = view.getUint32(offset + 4, true);
          // 'VP8X'
          if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
            if (offset + 8 < head.length && (head[offset + 8] & 0x02) !== 0) {
              isAnimatedImg = true;
            }
            break;
          }
          // 'ANIM'
          if (c0 === 0x41 && c1 === 0x4e && c2 === 0x49 && c3 === 0x4d) {
            isAnimatedImg = true;
            break;
          }
          const next = offset + 8 + chunkSize + (chunkSize & 1);
          if (next <= offset) break;
          offset = next;
        }
      } else if (type === 'image/gif' && head.length >= 14) {
        // Walk GIF blocks and count Image Descriptors (0x2C); >= 2 frames means animated
        const packed = head[10];
        let pos = 13;
        if ((packed & 0x80) !== 0) {
          pos += 3 * (1 << ((packed & 0x07) + 1));
        }
        let frames = 0;
        while (pos < head.length && frames < 2) {
          const intro = head[pos++];
          if (intro === 0x2c) {
            frames++;
            if (pos + 9 > head.length) break;
            const imgPacked = head[pos + 8];
            pos += 9;
            if ((imgPacked & 0x80) !== 0) {
              pos += 3 * (1 << ((imgPacked & 0x07) + 1));
            }
            pos++; // LZW min code size
            while (pos < head.length) {
              const sz = head[pos++];
              if (sz === 0) break;
              pos += sz;
            }
          } else if (intro === 0x21) {
            pos++; // extension label
            while (pos < head.length) {
              const sz = head[pos++];
              if (sz === 0) break;
              pos += sz;
            }
          } else {
            break;
          }
        }
        isAnimatedImg = frames >= 2;
      }
    } catch {
      isAnimatedImg = false;
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    if (isAnimatedImg) {
      img.style.position = 'fixed';
      img.style.left = '-9999px';
      img.style.top = '-9999px';
      img.style.opacity = '0';
      img.style.zIndex = '-1';
      img.style.pointerEvents = 'none';
    }
    img.onload = () => {
      const naturalW = img.naturalWidth || img.width || 2048;
      const naturalH = img.naturalHeight || img.height || 2048;
      clearMapMedia();
      runtime.mapObjectUrl = url;
      runtime.mapImage = img;
      runtime.mapBlob = blob;
      runtime.mapIsAnimated = isAnimatedImg;
      if (isAnimatedImg) {
        document.body.appendChild(img);
      }
      resolve({ width: naturalW, height: naturalH });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode map image'));
    };
    img.src = url;
  });
}

export async function reloadSceneLayerBlob(
  layer: 'map' | 'fog' | 'paint'
): Promise<void> {
  if (runtime.activeSceneId === null) return;
  const id = runtime.activeSceneId;

  if (layer === 'map') {
    mapBlobCache.delete(id);
    const mapBlob = await getCachedOrFetchMapBlob(id);
    if (runtime.activeSceneId !== id) return;
    if (mapBlob) {
      const dims = await loadMapMediaFromBlob(mapBlob);
      if (runtime.activeSceneId !== id) return;
      initFogCanvas(dims.width, dims.height, true);
      initPaintCanvas(dims.width, dims.height, true);
      const fogBlob = await api.fetchSceneFogBlob(id);
      if (runtime.activeSceneId === id && fogBlob) {
        await restoreFogBlob(fogBlob);
      }
    }
  } else if (layer === 'fog') {
    const fogBlob = await api.fetchSceneFogBlob(id);
    if (runtime.activeSceneId !== id) return;
    await restoreFogBlob(fogBlob);
  } else if (layer === 'paint') {
    const paintBlob = await api.fetchScenePaintBlob(id);
    if (runtime.activeSceneId !== id) return;
    await restorePaintBlob(paintBlob);
  }
  if (runtime.activeSceneId === id) {
    draw();
  }
}

let pendingApply: {
  scene: SceneData;
  onUiSync: () => void;
  preserveCamera: boolean;
} | null = null;

export function applySceneData(
  scene: SceneData,
  onUiSync: () => void,
  preserveCamera = false
): Promise<void> {
  if (inFlightApply && inFlightApply.sceneId === scene.id) {
    // Queue the latest snapshot instead of dropping it
    pendingApply = { scene, onUiSync, preserveCamera };
    return inFlightApply.promise;
  }

  pendingApply = null;
  const seq = ++applySeq;
  const promise = applySceneDataImpl(scene, onUiSync, preserveCamera, seq).finally(
    () => {
      if (inFlightApply?.promise === promise) {
        inFlightApply = null;
      }
      if (pendingApply) {
        const next = pendingApply;
        pendingApply = null;
        void applySceneData(next.scene, next.onUiSync, next.preserveCamera);
      }
    }
  );
  inFlightApply = { sceneId: scene.id, promise };
  return promise;
}

async function applySceneDataImpl(
  scene: SceneData,
  onUiSync: () => void,
  preserveCamera: boolean,
  seq: number
): Promise<void> {
  const sceneChanged = runtime.activeSceneId !== scene.id;
  if (sceneChanged) {
    resetPaintHistory();
    pruneUnusedMapObjectMedia(
      Array.isArray(scene.mapObjects)
        ? scene.mapObjects.map((o) => o.assetUrl).filter(Boolean)
        : []
    );
  }
  if (sceneChanged && runtime.activeSceneId !== null) {
    saveActiveSceneCamera();
  }
  runtime.activeSceneId = scene.id;
  runtime.activeSceneName = scene.name;

  if (sceneChanged) {
    runtime.selectedTokenId = null;
    runtime.selectedPaintObjectId = null;
    runtime.selectedWallId = null;
    runtime.selectedLightId = null;
    runtime.selectedAutomationId = null;
    runtime.pendingAutomationDraft = null;
    runtime.draftWall = null;
    runtime.wallChain = null;
    runtime.wallSnapPreview = null;
    activeVfx.length = 0;
  }

  Object.assign(grid, scene.grid);
  const shouldRestoreCamera = !preserveCamera || sceneChanged;
  let hadSavedCamera = false;
  if (shouldRestoreCamera) {
    const savedCam = loadSavedSceneCamera(scene.id);
    if (savedCam) {
      hadSavedCamera = true;
      Object.assign(camera, savedCam);
    } else {
      Object.assign(camera, scene.camera);
    }
  }
  fog.enabled = Boolean(scene.fog.enabled);
  fog.peek = Boolean(scene.fog.peek);
  if (scene.fog.brushSize) fog.brushSize = scene.fog.brushSize;
  los.enabled = Boolean(scene.los.enabled);
  los.peek = Boolean(scene.los.peek);
  if (typeof scene.los.wallSnap === 'boolean') {
    los.wallSnap = scene.los.wallSnap;
  }

  if (scene.lighting) {
    lighting.enabled = Boolean(scene.lighting.enabled);
    lighting.ambient = scene.lighting.ambient;
    lighting.zones = Array.isArray(scene.lighting.zones)
      ? scene.lighting.zones.map((z) => ({ ...z }))
      : [];
  } else {
    lighting.zones = [];
  }
  if (Array.isArray(scene.lights)) {
    lights.length = 0;
    lights.push(...scene.lights);
  }
  if (Array.isArray(scene.automations)) {
    automations.length = 0;
    automations.push(...scene.automations);
    preloadAutomationVfxMedia();
  } else if (sceneChanged) {
    automations.length = 0;
  }
  if (Array.isArray(scene.mapObjects)) {
    mapObjects.length = 0;
    mapObjects.push(...scene.mapObjects);
  } else if (sceneChanged) {
    mapObjects.length = 0;
  }

  if (scene.combat && typeof scene.combat === 'object') {
    combatState.started = Boolean(scene.combat.started);
    combatState.round = typeof scene.combat.round === 'number' ? scene.combat.round : 0;
    combatState.activeKey =
      typeof scene.combat.activeKey === 'string' ? scene.combat.activeKey : null;
    combatState.entries = Array.isArray(scene.combat.entries)
      ? scene.combat.entries.map((e) => ({ ...e }))
      : [];
  } else if (sceneChanged) {
    combatState.started = false;
    combatState.round = 0;
    combatState.activeKey = null;
    combatState.entries = [];
  }

  tokens.length = 0;
  tokens.push(...scene.tokens);
  walls.length = 0;
  walls.push(...scene.walls);
  normalizeLoadedWallGroups(walls);
  if (Array.isArray(scene.paintObjects)) {
    paintObjects.length = 0;
    paintObjects.push(...scene.paintObjects);
  } else {
    loadPaintObjectsLocal(scene.id);
  }
  invalidateLosCache();
  onSceneChangedHook?.(sceneChanged);
  if (sceneChanged) {
    clearMapMedia();
  }

  if (sceneChanged || (scene.hasMap && !getActiveMapSource())) {
    const [mapBlob, fogBlob, paintBlob] = await Promise.all([
      scene.hasMap ? getCachedOrFetchMapBlob(scene.id) : Promise.resolve(null),
      scene.hasFog ? api.fetchSceneFogBlob(scene.id) : Promise.resolve(null),
      scene.hasPaint ? api.fetchScenePaintBlob(scene.id) : Promise.resolve(null),
    ]);

    if (seq !== applySeq) return;

    if (!scene.hasMap || !mapBlob) {
      clearMapMedia();
      initFogCanvas(2048, 2048, true);
      initPaintCanvas(2048, 2048, false);
      forceFogRevealResync();
    } else {
      const dims = await loadMapMediaFromBlob(mapBlob);
      if (seq !== applySeq) return;
      initFogCanvas(dims.width, dims.height, true);
      initPaintCanvas(dims.width, dims.height, false);
      forceFogRevealResync();
    }

    if (fogBlob) {
      await restoreFogBlob(fogBlob);
    }
    if (paintBlob) {
      await restorePaintBlob(paintBlob);
    }
  }

  if (seq !== applySeq) return;
  if (shouldRestoreCamera) {
    const dims = getActiveMapDimensions();
    if (dims && dims.width > 0 && dims.height > 0) {
      if (!hadSavedCamera || !isMapVisibleInViewport(dims)) {
        fitMapToViewport();
      }
    }
  }
  onUiSync();
  draw();
}

export async function uploadActiveMapBlob(blob: Blob): Promise<void> {
  if (runtime.activeSceneId === null) return;
  touchMapCache(runtime.activeSceneId, blob);
  try {
    await api.uploadSceneMap(runtime.activeSceneId, blob);
  } catch (err) {
    console.warn('Could not upload map to backend:', err);
  }
}

export async function flushDirtyBlobsNow(): Promise<void> {
  if (runtime.activeSceneId === null) return;
  const sceneId = runtime.activeSceneId;

  try {
    if (runtime.fogDirty) {
      const canPersistFog =
        Boolean(runtime.currentUser?.isAdmin) ||
        runtime.currentUser?.role === 'gm';
      if (
        canPersistFog &&
        fogCanvas.width >= 64 &&
        fogCanvas.height >= 64
      ) {
        runtime.fogDirty = false;
        try {
          const fogBlob = await new Promise<Blob | null>((resolve) =>
            fogCanvas.toBlob(resolve, 'image/png')
          );
          if (fogBlob) {
            await api.uploadSceneFog(sceneId, fogBlob);
          }
        } catch (err) {
          runtime.fogDirty = true;
          throw err;
        }
      } else {
        runtime.fogDirty = false;
      }
    }

    if (runtime.paintDirty) {
      runtime.paintDirty = false;
      try {
        const paintBlob = await new Promise<Blob | null>((resolve) =>
          paintCanvas.toBlob(resolve, 'image/png')
        );
        if (paintBlob) {
          await api.uploadScenePaint(sceneId, paintBlob);
        }
      } catch (err) {
        runtime.paintDirty = true;
        throw err;
      }
    }
  } catch (err) {
    console.warn('Could not upload canvas layer blob:', err);
  }
}

export function scheduleSave(delayMs = 300): void {
  if (!runtime.fogDirty && !runtime.paintDirty) return;
  clearTimeout(blobSaveTimer);
  blobSaveTimer = setTimeout(() => {
    void flushDirtyBlobsNow();
  }, delayMs);
}

setOnFogRevealedCallback(() => {
  if (runtime.currentUser) {
    scheduleSave(650);
  }
});

export async function restoreState(onUiSync: () => void): Promise<void> {
  try {
    const { scene } = await api.getActiveScene();
    await applySceneData(scene, onUiSync, false);
  } catch (err) {
    console.warn('Could not restore scene from server:', err);
  }
}
