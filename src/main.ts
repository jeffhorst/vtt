import './styles.css';
import { api } from './api';
import {
  evaluateDoorInteractionAutomations,
  evaluateTokenMoveAutomations,
  findAutomationAt,
  setAutomationEngineCallbacks,
  syncAutomationsToServer,
  triggerAutomationNow,
} from './automations/automationEngine';
import {
  findLightAt,
  findSpellTemplateAt,
  findTokenAt,
  findWallAt,
  snapToGridCenter,
  snapToGridIntersection,
} from './geometry';
import { detectGrid } from './gridDetect';
import {
  copySelectedMapObject,
  findMapObjectAt,
  pasteMapObject,
  placeMapObjectAt,
  syncMapObjectsToServer,
} from './mapObjects';
import {
  copyPaintSelection,
  deletePaintSelection,
  findPaintObjectAt,
  handlePaintPointerDown,
  handlePaintPointerMove,
  handlePaintPointerUp,
  markPaintChanged,
  movePaintObject,
  pastePaintSelection,
  pushPaintHistory,
  redoPaint,
  undoPaint,
} from './paint/paintEngine';
import {
  applySceneData,
  clearMapCache,
  fitMapToViewport,
  flushDirtyBlobsNow,
  isMapVisibleInViewport,
  loadMapMediaFromBlob,
  restoreState,
  saveActiveSceneCamera,
  scheduleSave,
  setOnSceneChangedHook,
  uploadActiveMapBlob,
} from './persistence';
import {
  draw,
  forceFogRevealResync,
  initRenderer,
  invalidateLosCache,
  isDoorVisibleToPlayers,
  isLightVisibleToPlayers,
  isTokenVisibleToPlayers,
  paintFogDot,
  findAmbientZoneAt,
  paintFogLine,
  resizeCanvas,
  resolveDraftAmbientZoneBounds,
} from './renderer';
import {
  activeDrags,
  activeFogStrokes,
  activePings,
  activeRulers,
  activeVfx,
  automations,
  camera,
  campaignUsers,
  canControlToken,
  characterCacheById,
  clearMapMedia,
  fog,
  fogCanvas,
  fogCtx,
  getActiveMapDimensions,
  getActiveMapSource,
  getTokenRadiusForPf1eSize,
  grid,
  initFogCanvas,
  initPaintCanvas,
  isEffectiveGmMapView,
  isPcToken,
  lighting,
  lights,
  los,
  mapObjects,
  navPointers,
  paintState,
  rulesConfig,
  runtime,
  saveWallPrefs,
  screenToWorld,
  snapToGrid,
  spellTemplates,
  tokens,
  walls,
  worldToCell,
  zoomAt,
} from './state';
import type {
  AutomationShape,
  FloatingWindowInstance,
  FogTool,
  HandoutItem,
  LightSource,
  Pf1eCharacter,
  SpellTemplate,
  SpellTemplateKind,
  ToolMode,
  WallDrawMode,
  WallSegment,
} from './types';
import {
  buildEllipseWallSpecs,
  buildRectWallSpecs,
  constrainLineAngle,
  createWallGroupId,
  finishWallHandleDrag,
  getSelectedWalls,
  hitTestWallHandle,
  isGroupedId,
  isWallCurved,
  prepareGroupForNewWalls,
  projectPointOnWall,
  reconcileAfterWallsEdited,
  reconcileGroupAfterRemoval,
  resolveConstrainedBoxCorners,
  sliceWallParametric,
  snapPointToWalls,
  snapWallTranslation,
  startWallHandleDrag,
  updateWallHandleDrag,
  type NewWallSpec,
  type WallHandleDragSession,
} from './wallTools';
import {
  createAccordionSection,
  createFloatingWindow,
} from './ui/floatingWindow';
import {
  setupActorsTab,
  setupChatTab,
  setupConfigTab,
  setupScenesAccordion,
} from './ui/menuTabs';
import {
  populateCombatPanel,
  type CombatPanelController,
} from './ui/combatPanel';
import {
  populateLightingPanel,
  type LightingPanelController,
} from './ui/lightingPanel';
import {
  populateAutomationsPanel,
  type AutomationsPanelController,
} from './ui/automationsPanel';
import {
  populateObjectsPanel,
  type ObjectsPanelController,
} from './ui/objectsPanel';
import { createObjectBar, type ObjectBarController } from './ui/objectBar';
import { createCodexWindow } from './ui/codexWindow';
import { createHandoutsWindow } from './ui/handoutsWindow';
import { openAvatarWindow } from './ui/avatarWindow';
import { openBestiaryPicker } from './ui/bestiaryPicker';
import { buildCodexSearchQueries } from './pf1e/calc';
import {
  closeAllCharacterSheets,
  closeCharacterSheet,
  getLastFocusedCharacterId,
  getOpenCharacter,
  isCharacterSheetOpen,
  openCharacterSheet,
  refreshAllOpenCharacterSheets,
  saveAndRefreshOpenCharacter,
} from './ui/characterSheet';
import { pruneUnusedMapObjectMedia } from './mapObjects';
import { applyThemeColor, getSavedThemeColor } from './ui/theme';
import {
  PAINT_PALETTE,
  populatePaintPanel,
  type PaintPanelController,
} from './ui/paintWindow';
import {
  hitTestGizmoHandle,
  startGizmoDrag,
  updateGizmoDrag,
  type GizmoDragSession,
} from './transformGizmo';
import {
  connectRealtimeSync,
  disconnectRealtimeSync,
  initRealtimeSync,
  sendSyncAction,
  sendTokenMoveDelta,
  type SyncConnectionState,
} from './sync';
import { createLobbyView } from './ui/lobbyView';
import { createLoginView } from './ui/loginView';

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required element #${id} not found`);
  }
  return el as T;
}

const canvas = requireEl<HTMLCanvasElement>('table');
initRenderer(canvas);

const mapInput = requireEl<HTMLInputElement>('map-input');

// Scene & Fog UI elements populated inside Menu/Tools accordions
let gridSizeSlider: HTMLInputElement | undefined;
let gridSizeVal: HTMLElement | undefined;
let gridSizeMinus: HTMLButtonElement | undefined;
let gridSizePlus: HTMLButtonElement | undefined;
let gridSizeRound: HTMLButtonElement | undefined;
let gridToggleBtn: HTMLButtonElement | undefined;
let gridOffsetVal: HTMLElement | undefined;
let autoAlignBtn: HTMLButtonElement | undefined;
let gridDetectStatus: HTMLElement | undefined;
let gridColorBtn: HTMLButtonElement | undefined;
let gridColorSwatches: Map<string, HTMLButtonElement> | undefined;
let gridOpacitySlider: HTMLInputElement | undefined;
let gridOpacityVal: HTMLElement | undefined;

let fogEnableBtn: HTMLButtonElement | undefined;
let fogPeekBtn: HTMLButtonElement | undefined;
let fogToolReveal: HTMLButtonElement | undefined;
let fogToolHide: HTMLButtonElement | undefined;
let fogBrushSlider: HTMLInputElement | undefined;
let fogBrushVal: HTMLElement | undefined;

let losEnableBtn: HTMLButtonElement | undefined;
let losPeekBtn: HTMLButtonElement | undefined;
let losWallLineBtn: HTMLButtonElement | undefined;
let losWallChainBtn: HTMLButtonElement | undefined;
let losWallRectBtn: HTMLButtonElement | undefined;
let losWallEllipseBtn: HTMLButtonElement | undefined;
let losWallSnapBtn: HTMLButtonElement | undefined;
let losToolDoor: HTMLButtonElement | undefined;
let losToolSecretDoor: HTMLButtonElement | undefined;
let losToolErase: HTMLButtonElement | undefined;

let toolsSelectBtn: HTMLButtonElement | undefined;
let toolsPanBtn: HTMLButtonElement | undefined;
let toolsRulerBtn: HTMLButtonElement | undefined;
let toolsConeBtn: HTMLButtonElement | undefined;
let toolsRadiusBtn: HTMLButtonElement | undefined;
let toolsLineBtn: HTMLButtonElement | undefined;
let toolsCubeBtn: HTMLButtonElement | undefined;
let toolsPingBtn: HTMLButtonElement | undefined;
let toolsAoeSizeSlider: HTMLInputElement | undefined;
let toolsAoeSizeVal: HTMLSpanElement | undefined;

function isAoeTool(tool: ToolMode): boolean {
  return (
    tool === 'aoe-cone' ||
    tool === 'aoe-radius' ||
    tool === 'aoe-line' ||
    tool === 'aoe-cube'
  );
}

function getAoeToolKind(tool: ToolMode): SpellTemplateKind | null {
  if (tool === 'aoe-cone') return 'cone';
  if (tool === 'aoe-radius') return 'radius';
  if (tool === 'aoe-line') return 'line';
  if (tool === 'aoe-cube') return 'cube';
  return null;
}

function snapTemplateOrigin(
  kind: SpellTemplateKind,
  sizeFt: number,
  wx: number,
  wy: number
): { x: number; y: number } {
  const scale = rulesConfig.feetPerSquare || 5;
  const isOddSquares = Math.round(sizeFt / scale) % 2 === 1;
  if (kind === 'line' || (kind === 'cube' && isOddSquares)) {
    return snapToGridCenter(wx, wy);
  }
  return snapToGridIntersection(wx, wy);
}

function emitMapPing(wx: number, wy: number): void {
  const color = runtime.currentUser?.role === 'gm' ? '#facc15' : '#38bdf8';
  const label =
    runtime.currentUser?.displayName || runtime.currentUser?.username || 'Ping';
  activePings.push({
    id: Date.now() + Math.floor(Math.random() * 1000),
    x: wx,
    y: wy,
    color,
    label,
    createdAt: performance.now(),
    durationMs: 1800,
  });
  sendSyncAction({ action: 'map:ping', x: wx, y: wy, color, label });
  draw();
}

function syncTemplatesToServer(): void {
  sendSyncAction({ action: 'templates:sync', templates: spellTemplates });
}

function resetView(): void {
  fitMapToViewport();
  saveActiveSceneCamera();
  draw();
}

function syncGridUI(): void {
  if (
    !gridSizeSlider ||
    !gridSizeVal ||
    !gridOffsetVal ||
    !gridToggleBtn
  ) {
    return;
  }
  gridSizeSlider.value = String(grid.size);
  gridSizeVal.textContent = `${Number(grid.size.toFixed(2))} px`;
  gridOffsetVal.textContent = `${Number(grid.offsetX.toFixed(1))}, ${Number(grid.offsetY.toFixed(1))}`;
  gridToggleBtn.textContent = grid.visible ? 'Hide Grid' : 'Show Grid';
  const activeGridHex = (grid.color ?? '#ffffff').toLowerCase();
  if (gridColorBtn) gridColorBtn.style.background = grid.color ?? '#ffffff';
  if (gridColorSwatches) {
    for (const [hex, sw] of gridColorSwatches) {
      sw.classList.toggle('active', hex === activeGridHex);
    }
  }
  const alpha =
    typeof grid.opacity === 'number'
      ? Math.min(1, Math.max(0, grid.opacity))
      : 0.25;
  if (gridOpacitySlider) gridOpacitySlider.value = String(alpha);
  if (gridOpacityVal) gridOpacityVal.textContent = `${Math.round(alpha * 100)}%`;
}

function setGridSize(nextSize: number): void {
  const prevSize = grid.size;
  const clamped = Math.min(256, Math.max(16, nextSize));
  grid.size = clamped;

  if (prevSize > 0 && clamped !== prevSize) {
    const scale = clamped / prevSize;
    for (const t of tokens) {
      t.x = grid.offsetX + (t.x - grid.offsetX) * scale;
      t.y = grid.offsetY + (t.y - grid.offsetY) * scale;
      if (typeof t.size === 'number') {
        t.size = Math.max(6, t.size * scale);
      }
      sendSyncAction({
        action: 'token:move',
        id: t.id,
        x: Math.round(t.x * 10) / 10,
        y: Math.round(t.y * 10) / 10,
        ...(typeof t.size === 'number' ? { size: Math.round(t.size * 10) / 10 } : {}),
        dragging: false,
      });
    }
    for (const w of walls) {
      w.x1 = grid.offsetX + (w.x1 - grid.offsetX) * scale;
      w.y1 = grid.offsetY + (w.y1 - grid.offsetY) * scale;
      w.x2 = grid.offsetX + (w.x2 - grid.offsetX) * scale;
      w.y2 = grid.offsetY + (w.y2 - grid.offsetY) * scale;
      if (typeof w.mx === 'number' && typeof w.my === 'number') {
        w.mx = grid.offsetX + (w.mx - grid.offsetX) * scale;
        w.my = grid.offsetY + (w.my - grid.offsetY) * scale;
      }
    }
    syncUpdatedWalls(walls);
    invalidateLosCache();
  }

  syncGridUI();
  draw();
  sendSyncAction({ action: 'grid:update', grid: { ...grid } });
}

function nudgeGrid(dx: number, dy: number): void {
  grid.offsetX = (((grid.offsetX + dx) % grid.size) + grid.size) % grid.size;
  grid.offsetY = (((grid.offsetY + dy) % grid.size) + grid.size) % grid.size;
  syncGridUI();
  draw();
  sendSyncAction({ action: 'grid:update', grid: { ...grid } });
}

let paintCtrl: PaintPanelController | undefined;
let combatCtrl: CombatPanelController | undefined;
let lightingCtrl: LightingPanelController | undefined;
let automationsCtrl: AutomationsPanelController | undefined;
let objectsCtrl: ObjectsPanelController | undefined;
let objectBar: ObjectBarController | undefined;

function syncUpdatedWalls(list: WallSegment[]): void {
  if (list.length === 0) return;
  if (list.length === 1) {
    const w = list[0];
    sendSyncAction({
      action: 'wall:update',
      id: w.id,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      mx: w.mx ?? null,
      my: w.my ?? null,
      groupId: w.groupId ?? null,
      open: w.open,
      revealed: w.revealed,
    });
    return;
  }
  sendSyncAction({
    action: 'wall:update-many',
    walls: list.map((w) => ({
      id: w.id,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      mx: w.mx ?? null,
      my: w.my ?? null,
      groupId: w.groupId ?? null,
      open: w.open,
      revealed: w.revealed,
    })),
  });
}

function commitWallSpecs(
  specs: NewWallSpec[],
  preferredGroupId?: string | null
): string | null {
  if (specs.length === 0) return preferredGroupId ?? null;
  const { groupId, updatedExisting } = prepareGroupForNewWalls(
    specs,
    preferredGroupId
  );
  syncUpdatedWalls(updatedExisting);

  if (specs.length === 1) {
    const sp = specs[0];
    sendSyncAction({
      action: 'wall:add',
      wallType: 'wall',
      x1: sp.x1,
      y1: sp.y1,
      x2: sp.x2,
      y2: sp.y2,
      mx: sp.mx,
      my: sp.my,
      groupId,
    });
  } else {
    sendSyncAction({
      action: 'wall:add-many',
      walls: specs.map((sp) => ({
        wallType: 'wall',
        x1: sp.x1,
        y1: sp.y1,
        x2: sp.x2,
        y2: sp.y2,
        mx: sp.mx,
        my: sp.my,
        groupId,
      })),
    });
  }
  return groupId;
}

function syncToolUI(): void {
  toolsSelectBtn?.classList.toggle('active', runtime.activeTool === 'select');
  toolsPanBtn?.classList.toggle('active', runtime.activeTool === 'pan');
  toolsRulerBtn?.classList.toggle('active', runtime.activeTool === 'ruler');
  toolsConeBtn?.classList.toggle('active', runtime.activeTool === 'aoe-cone');
  toolsRadiusBtn?.classList.toggle(
    'active',
    runtime.activeTool === 'aoe-radius'
  );
  toolsLineBtn?.classList.toggle('active', runtime.activeTool === 'aoe-line');
  toolsCubeBtn?.classList.toggle('active', runtime.activeTool === 'aoe-cube');
  toolsPingBtn?.classList.toggle('active', runtime.activeTool === 'ping');
  fogToolReveal?.classList.toggle(
    'active',
    runtime.activeTool === 'fog' && fog.tool === 'reveal'
  );
  fogToolHide?.classList.toggle(
    'active',
    runtime.activeTool === 'fog' && fog.tool === 'hide'
  );
  const drawMode = los.wallDrawMode ?? 'line';
  const isWallTool = runtime.activeTool === 'los-wall';
  losWallLineBtn?.classList.toggle('active', isWallTool && drawMode === 'line');
  losWallChainBtn?.classList.toggle('active', isWallTool && drawMode === 'chain');
  losWallRectBtn?.classList.toggle('active', isWallTool && drawMode === 'rect');
  losWallEllipseBtn?.classList.toggle(
    'active',
    isWallTool && drawMode === 'ellipse'
  );
  if (losWallSnapBtn) {
    const snapOn = los.wallSnap !== false;
    losWallSnapBtn.textContent = snapOn ? 'Snap Walls: On' : 'Snap Walls: Off';
    losWallSnapBtn.classList.toggle('active', snapOn);
  }
  losToolDoor?.classList.toggle('active', runtime.activeTool === 'los-door');
  losToolSecretDoor?.classList.toggle(
    'active',
    runtime.activeTool === 'los-secret-door'
  );
  losToolErase?.classList.toggle('active', runtime.activeTool === 'los-erase');
  canvas.style.cursor =
    runtime.activeTool === 'place-light'
      ? 'none'
      : runtime.activeTool === 'paint'
        ? paintState.tool === 'text'
          ? 'text'
          : 'crosshair'
        : runtime.activeTool === 'place-object' ||
            runtime.activeTool === 'draw-ambient-zone' ||
            isAoeTool(runtime.activeTool) ||
            runtime.activeTool === 'ping'
          ? 'crosshair'
          : '';
  if (runtime.activeTool !== 'place-light') {
    runtime.pendingLight = null;
    if (
      runtime.activeTool !== 'place-automation' &&
      runtime.activeTool !== 'paint' &&
      !isAoeTool(runtime.activeTool)
    ) {
      runtime.cursorWorldPos = null;
    }
  }
  if (runtime.activeTool !== 'draw-ambient-zone') {
    runtime.pendingAmbientZone = null;
    runtime.draftAmbientZone = null;
  }
  if (!isAoeTool(runtime.activeTool)) {
    runtime.pendingTemplateDraft = null;
  }
  if (runtime.activeTool !== 'place-automation') {
    runtime.pendingAutomationDraft = null;
  }
  if (runtime.activeTool !== 'place-object') {
    runtime.pendingMapObject = null;
  }
  if (runtime.activeTool !== 'los-wall') {
    runtime.wallChain = null;
  }
  if (
    runtime.activeTool !== 'los-wall' &&
    runtime.activeTool !== 'los-door' &&
    runtime.activeTool !== 'los-secret-door'
  ) {
    runtime.wallSnapPreview = null;
  }
  lightingCtrl?.syncUI();
  automationsCtrl?.syncUI();
  objectsCtrl?.syncUI();
  paintCtrl?.syncUI();
}

function setWallDrawTool(mode: WallDrawMode): void {
  los.wallDrawMode = mode;
  runtime.wallChain = null;
  runtime.draftWall = null;
  runtime.wallSnapPreview = null;
  saveWallPrefs();
  setActiveTool('los-wall');
}

function setActiveTool(tool: ToolMode): void {
  runtime.activeTool = tool;
  syncToolUI();
  draw();
}

function syncFogUI(): void {
  if (!fogEnableBtn || !fogPeekBtn || !fogBrushSlider || !fogBrushVal) return;
  fogEnableBtn.textContent = fog.enabled ? 'On' : 'Off';
  fogEnableBtn.classList.toggle('active', fog.enabled);
  fogPeekBtn.textContent = fog.peek ? 'On' : 'Off';
  fogPeekBtn.classList.toggle('active', fog.peek);
  fogBrushSlider.value = String(fog.brushSize);
  fogBrushVal.textContent = `${fog.brushSize} px`;
  syncToolUI();
}

function setFogBrush(mode: FogTool): void {
  fog.tool = mode;
  if (!fog.enabled) fog.enabled = true;
  runtime.activeTool = 'fog';
  syncFogUI();
  draw();
  sendSyncAction({
    action: 'fog:update',
    fog: { enabled: fog.enabled, peek: fog.peek, brushSize: fog.brushSize },
  });
}

function syncLosUI(): void {
  if (!losEnableBtn || !losPeekBtn) return;
  losEnableBtn.textContent = los.enabled ? 'On' : 'Off';
  losEnableBtn.classList.toggle('active', los.enabled);
  losPeekBtn.textContent = los.peek ? 'On' : 'Off';
  losPeekBtn.classList.toggle('active', los.peek);
  syncToolUI();
}

function autoAlignGrid(): void {
  if (!gridDetectStatus) return;
  const mapSrc = getActiveMapSource();
  if (!mapSrc) {
    gridDetectStatus.textContent = 'Load a map first';
    return;
  }

  const result = detectGrid(mapSrc);
  if (!result) {
    gridDetectStatus.textContent = 'No grid detected';
    return;
  }

  grid.size = result.size;
  grid.offsetX = result.offsetX;
  grid.offsetY = result.offsetY;
  syncGridUI();
  draw();
  sendSyncAction({ action: 'grid:update', grid: { ...grid } });
  gridDetectStatus.textContent = `Matched ${result.size} px grid`;
}

function isSupportedMapFile(file: File): boolean {
  if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
    return true;
  }
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith('.webm') ||
    lower.endsWith('.mp4') ||
    lower.endsWith('.m4v') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg')
  );
}

function loadMapFile(file: File | undefined): void {
  if (!file || !isSupportedMapFile(file)) return;

  const lower = file.name.toLowerCase();
  const normalizedBlob: Blob =
    lower.endsWith('.m4v') || file.type === 'video/x-m4v'
      ? file.slice(0, file.size, 'video/mp4')
      : file;

  const mapName = file.name.replace(/\.[^.]+$/, '');

  void (async () => {
    try {
      saveActiveSceneCamera();
      await flushDirtyBlobsNow();
      const { scene } = await api.createScene(mapName);
      await applySceneData(scene, syncAllUI);
      const dims = await loadMapMediaFromBlob(normalizedBlob);
      initFogCanvas(dims.width, dims.height, true);
      initPaintCanvas(dims.width, dims.height, false);
      forceFogRevealResync();
      runtime.fogDirty = true;
      resetView();
      autoAlignGrid();
      await uploadActiveMapBlob(normalizedBlob);
      await api.uploadSavedMap(mapName, normalizedBlob, scene.id);
      scheduleSave();
      await Promise.all([refreshScenes(), refreshSavedMaps?.()]);
    } catch (err) {
      console.warn('Could not load map file:', err);
    }
  })();
}

// --- Canvas Pointer & Wheel Events ---
const activePaintDrags = new Map<
  number,
  { id: number; lastX: number; lastY: number; moved: boolean }
>();
const activeWallDrags = new Map<
  number,
  {
    primaryId: number;
    isDoor: boolean;
    startWorldX: number;
    startWorldY: number;
    moved: boolean;
    snapshots: WallSegment[];
    priorGroupIds: string[];
  }
>();
const activeLightDrags = new Map<
  number,
  { id: number; offsetX: number; offsetY: number; moved: boolean }
>();
const activeAutomationDrags = new Map<
  number,
  { id: number; lastX: number; lastY: number; moved: boolean }
>();
const activeMapObjectDrags = new Map<
  number,
  { id: number; lastX: number; lastY: number; moved: boolean }
>();
const activeAmbientZoneDrags = new Map<
  number,
  { id: number; lastX: number; lastY: number; moved: boolean }
>();
const activeTemplateDrags = new Map<
  number,
  { id: number; offsetX: number; offsetY: number; moved: boolean }
>();
let activeGizmoDrag: GizmoDragSession | null = null;
let activeWallHandleDrag: WallHandleDragSession | null = null;
let activeChainPress: { pointerId: number; startX: number; startY: number } | null =
  null;

function snapDoorPoint(
  wx: number,
  wy: number,
  shiftOrigin?: { x: number; y: number }
): { x: number; y: number } {
  let tx = wx;
  let ty = wy;
  if (shiftOrigin) {
    const c = constrainLineAngle(shiftOrigin.x, shiftOrigin.y, tx, ty);
    tx = c.x;
    ty = c.y;
  }
  const snap = snapPointToWalls(tx, ty, { forceSnap: true });
  if (snap.snapped && snap.kind) {
    runtime.wallSnapPreview = { x: snap.x, y: snap.y, kind: snap.kind };
    return { x: snap.x, y: snap.y };
  }
  runtime.wallSnapPreview = null;
  return { x: tx, y: ty };
}

function eraseWallSegment(hit: WallSegment): void {
  const idx = walls.indexOf(hit);
  if (idx !== -1) walls.splice(idx, 1);
  if (runtime.selectedWallId === hit.id) {
    runtime.selectedWallId = null;
    objectBar?.sync(false);
  }
  sendSyncAction({ action: 'wall:delete', id: hit.id });
  if (hit.type === 'wall' && isGroupedId(hit.groupId)) {
    const changed = reconcileGroupAfterRemoval([hit.groupId]);
    syncUpdatedWalls(changed);
  }
  invalidateLosCache();
  draw();
}

canvas.addEventListener(
  'touchstart',
  (e: TouchEvent) => {
    // Prevent browser scroll/zoom/long-press gestures from cancelling canvas pointer drags
    e.preventDefault();
  },
  { passive: false }
);

canvas.addEventListener('pointerdown', (e: PointerEvent) => {
  const isPaintText =
    runtime.activeTool === 'paint' && paintState.tool === 'text';
  if (!isPaintText) {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Some touch drivers/overlays reject pointer capture; continue without aborting
    }
  }

  const world = screenToWorld(e.clientX, e.clientY);

  if (runtime.activeTool === 'paint') {
    runtime.cursorWorldPos = world;
    handlePaintPointerDown(e, world);
    return;
  }

  if (
    runtime.activeTool === 'place-automation' &&
    runtime.pendingAutomationDraft
  ) {
    if (e.button !== 0) {
      setActiveTool('select');
      return;
    }
    const draft = runtime.pendingAutomationDraft;
    if (draft.shapeKind === 'point') {
      const col = Math.floor((world.x - grid.offsetX) / grid.size);
      const row = Math.floor((world.y - grid.offsetY) / grid.size);
      const px = e.altKey
        ? world.x
        : col * grid.size + grid.offsetX + grid.size / 2;
      const py = e.altKey
        ? world.y
        : row * grid.size + grid.offsetY + grid.size / 2;
      automationsCtrl?.createAutomationFromPlacement(
        { kind: 'point', x: px, y: py },
        draft.templateKey
      );
      setActiveTool('select');
      objectBar?.sync(true);
      return;
    }
    if (draft.shapeKind === 'circle') {
      const col = Math.floor((world.x - grid.offsetX) / grid.size);
      const row = Math.floor((world.y - grid.offsetY) / grid.size);
      const cx = e.altKey
        ? world.x
        : col * grid.size + grid.offsetX + grid.size / 2;
      const cy = e.altKey
        ? world.y
        : row * grid.size + grid.offsetY + grid.size / 2;
      automationsCtrl?.createAutomationFromPlacement(
        { kind: 'circle', x: cx, y: cy, radiusFt: draft.radiusFt || 10 },
        draft.templateKey
      );
      setActiveTool('select');
      objectBar?.sync(true);
      return;
    }
    if (draft.shapeKind === 'attached') {
      const hitDoor = findWallAt(world.x, world.y, 'door');
      const hitTok = !hitDoor ? findTokenAt(world.x, world.y) : null;
      const hitLight =
        !hitDoor && !hitTok ? findLightAt(world.x, world.y) : null;
      let shape: AutomationShape;
      if (hitDoor) {
        shape = {
          kind: 'attached',
          targetType: 'door',
          targetId: hitDoor.id,
          radiusFt: draft.radiusFt || 5,
        };
      } else if (hitTok) {
        shape = {
          kind: 'attached',
          targetType: 'token',
          targetId: hitTok.id,
          radiusFt: draft.radiusFt || 5,
        };
      } else if (hitLight) {
        shape = {
          kind: 'attached',
          targetType: 'light',
          targetId: hitLight.id,
          radiusFt: draft.radiusFt || 5,
        };
      } else {
        shape = { kind: 'point', x: world.x, y: world.y };
      }
      automationsCtrl?.createAutomationFromPlacement(
        shape,
        draft.templateKey
      );
      setActiveTool('select');
      objectBar?.sync(true);
      return;
    }
    // Drag-based shapes: rect, cone, line
    draft.startWorld = { x: world.x, y: world.y };
    draft.currentWorld = { x: world.x, y: world.y };
    draw();
    return;
  }

  if (runtime.activeTool === 'place-object' && runtime.pendingMapObject) {
    if (e.button === 0) {
      const spec = runtime.pendingMapObject;
      placeMapObjectAt(spec, world.x, world.y);
      runtime.pendingMapObject = null;
      setActiveTool('select');
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
    } else {
      runtime.pendingMapObject = null;
      setActiveTool('select');
    }
    return;
  }

  if (
    runtime.activeTool === 'draw-ambient-zone' &&
    runtime.pendingAmbientZone
  ) {
    if (e.button === 0 && runtime.currentUser?.role === 'gm') {
      runtime.draftAmbientZone = {
        shape: runtime.pendingAmbientZone.shape,
        ambient: runtime.pendingAmbientZone.ambient,
        startX: world.x,
        startY: world.y,
        curX: world.x,
        curY: world.y,
      };
      draw();
    } else {
      setActiveTool('select');
      lightingCtrl?.syncUI();
    }
    return;
  }

  if (runtime.activeTool === 'place-light' && runtime.pendingLight) {
    if (e.button === 0) {
      const preset = runtime.pendingLight;
      const newLight: LightSource = {
        id: Date.now() + Math.floor(Math.random() * 1000),
        ownerId: runtime.currentUser?.id ?? null,
        attachedTokenId: null,
        name: preset.name,
        kind: preset.kind,
        spellLevel: preset.spellLevel,
        x: world.x,
        y: world.y,
        enabled: true,
        innerRadiusFt: preset.innerRadiusFt,
        outerRadiusFt: preset.outerRadiusFt,
        color: preset.color,
      };
      lights.push(newLight);
      if (!lighting.enabled && runtime.currentUser?.role === 'gm') {
        lighting.enabled = true;
        sendSyncAction({
          action: 'lighting:update',
          lighting: { enabled: lighting.enabled, ambient: lighting.ambient },
        });
      }
      invalidateLosCache();
      sendSyncAction({ action: 'lights:sync', lights });
      runtime.selectedLightId = newLight.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      setActiveTool('select');
      objectBar?.sync(true);
    } else {
      setActiveTool('select');
    }
    return;
  }

  if (runtime.activeTool === 'los-wall') {
    const mode = los.wallDrawMode ?? 'line';

    if (mode === 'chain') {
      if (e.button === 2) {
        runtime.wallChain = null;
        activeChainPress = null;
        runtime.wallSnapPreview = null;
        draw();
        return;
      }
      if (e.button !== 0) return;

      if (!runtime.wallChain) {
        const snap = snapPointToWalls(world.x, world.y);
        runtime.wallSnapPreview =
          snap.snapped && snap.kind
            ? { x: snap.x, y: snap.y, kind: snap.kind }
            : null;
        runtime.wallChain = {
          points: [{ x: snap.x, y: snap.y }],
          groupId: createWallGroupId(),
          previewEnd: { x: snap.x, y: snap.y },
        };
        activeChainPress = {
          pointerId: e.pointerId,
          startX: snap.x,
          startY: snap.y,
        };
        draw();
        return;
      }

      const pts = runtime.wallChain.points;
      const first = pts[0];
      const last = pts[pts.length - 1];
      let tx = world.x;
      let ty = world.y;
      if (e.shiftKey) {
        const c = constrainLineAngle(last.x, last.y, tx, ty);
        tx = c.x;
        ty = c.y;
      }
      const snap = snapPointToWalls(tx, ty, {
        extraPoints: pts.length >= 2 ? [first] : undefined,
      });
      tx = snap.x;
      ty = snap.y;
      runtime.wallSnapPreview =
        snap.snapped && snap.kind
          ? { x: snap.x, y: snap.y, kind: snap.kind }
          : null;

      if (Math.hypot(tx - last.x, ty - last.y) >= 6) {
        const nextGrp = commitWallSpecs(
          [{ x1: last.x, y1: last.y, x2: tx, y2: ty, mx: null, my: null }],
          runtime.wallChain.groupId
        );
        if (nextGrp) runtime.wallChain.groupId = nextGrp;
        pts.push({ x: tx, y: ty });
        runtime.wallChain.previewEnd = { x: tx, y: ty };

        // Closed loop onto start vertex finishes the chain
        if (pts.length >= 3 && Math.hypot(tx - first.x, ty - first.y) <= 2) {
          runtime.wallChain = null;
          activeChainPress = null;
          runtime.wallSnapPreview = null;
        }
      } else if (pts.length >= 2) {
        // Clicking the current vertex again finishes the chain
        runtime.wallChain = null;
        activeChainPress = null;
        runtime.wallSnapPreview = null;
      }
      draw();
      return;
    }

    if (e.button !== 0) return;
    const snap = snapPointToWalls(world.x, world.y);
    runtime.wallSnapPreview =
      snap.snapped && snap.kind
        ? { x: snap.x, y: snap.y, kind: snap.kind }
        : null;
    runtime.draftWall = {
      pointerId: e.pointerId,
      type: 'wall',
      drawMode: mode,
      x1: snap.x,
      y1: snap.y,
      x2: snap.x,
      y2: snap.y,
    };
    draw();
    return;
  }

  if (
    runtime.activeTool === 'los-door' ||
    runtime.activeTool === 'los-secret-door'
  ) {
    if (e.button !== 0) return;
    const pt = snapDoorPoint(world.x, world.y);
    runtime.draftWall = {
      pointerId: e.pointerId,
      type: 'door',
      x1: pt.x,
      y1: pt.y,
      x2: pt.x,
      y2: pt.y,
    };
    draw();
    return;
  }

  if (runtime.activeTool === 'los-erase') {
    const hit = findWallAt(world.x, world.y);
    if (hit) {
      eraseWallSegment(hit);
    }
    return;
  }

  if (runtime.activeTool === 'fog' && fog.enabled) {
    activeFogStrokes.set(e.pointerId, { x: world.x, y: world.y });
    paintFogDot(world.x, world.y);
    runtime.fogDirty = true;
    draw();
    return;
  }

  if (
    runtime.activeTool === 'ping' ||
    (e.altKey &&
      (runtime.activeTool === 'select' ||
        runtime.activeTool === 'pan' ||
        runtime.activeTool === 'ruler'))
  ) {
    emitMapPing(world.x, world.y);
    return;
  }

  const aoeKind = getAoeToolKind(runtime.activeTool);
  if (aoeKind) {
    const origin = snapTemplateOrigin(aoeKind, runtime.aoeSizeFt, world.x, world.y);
    runtime.pendingTemplateDraft = {
      kind: aoeKind,
      x: origin.x,
      y: origin.y,
      angleRad: 0,
      sizeFt: runtime.aoeSizeFt,
      dragging: true,
    };
    draw();
    return;
  }

  if (runtime.activeTool === 'ruler') {
    const touchMinHitRadius =
    e.pointerType === 'touch' ? 28 / camera.zoom : 0;
  const token = findTokenAt(
    world.x,
    world.y,
    isTokenVisibleToPlayers,
    touchMinHitRadius
  );
    if (!token) {
      const cell = worldToCell(world.x, world.y);
      activeRulers.set(e.pointerId, {
        startCol: cell.col,
        startRow: cell.row,
        endCol: cell.col,
        endRow: cell.row,
      });
      draw();
      return;
    }
  }

  if (runtime.activeTool === 'pan') {
    navPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    return;
  }

  // Check 3-point wall handles (start, mid, end) on selected wall / wall group
  const wallHandleHit = hitTestWallHandle(world.x, world.y);
  if (wallHandleHit) {
    activeWallHandleDrag = startWallHandleDrag(
      e.pointerId,
      wallHandleHit,
      e.altKey
    );
    if (activeWallHandleDrag) {
      runtime.selectedWallId = wallHandleHit.wallId;
      canvas.style.cursor = 'grabbing';
      objectBar?.sync(false);
      draw();
      return;
    }
  }

  // Check transform gizmo handles (resize / rotate) on currently selected object
  const gizmoHandle = hitTestGizmoHandle(world.x, world.y);
  if (gizmoHandle) {
    activeGizmoDrag = startGizmoDrag(
      e.pointerId,
      gizmoHandle,
      world.x,
      world.y
    );
    if (activeGizmoDrag) {
      draw();
      return;
    }
  }

  const touchMinHitRadius =
    e.pointerType === 'touch' ? 28 / camera.zoom : 0;
  const token = findTokenAt(
    world.x,
    world.y,
    isTokenVisibleToPlayers,
    touchMinHitRadius
  );

  if (token) {
    runtime.selectedTokenId = token.id;
    runtime.selectedPaintObjectId = null;
    runtime.selectedWallId = null;
    runtime.selectedLightId = null;
    runtime.selectedAutomationId = null;
    runtime.selectedMapObjectId = null;
    lightingCtrl?.syncUI();
    automationsCtrl?.syncUI();
    objectsCtrl?.syncUI();

    // Bring touched token to top
    const idx = tokens.indexOf(token);
    if (idx !== -1) {
      tokens.splice(idx, 1);
      tokens.push(token);
    }

    if (canControlToken(token)) {
      const startCell = worldToCell(token.x, token.y);
      activeDrags.set(e.pointerId, {
        token,
        offsetX: token.x - world.x,
        offsetY: token.y - world.y,
        startCol: startCell.col,
        startRow: startCell.row,
      });
    }

    objectBar?.sync(true);
    draw();
  } else {
    const light = findLightAt(world.x, world.y, isLightVisibleToPlayers);
    if (light) {
      runtime.selectedLightId = light.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      activeLightDrags.set(e.pointerId, {
        id: light.id,
        offsetX: light.x - world.x,
        offsetY: light.y - world.y,
        moved: false,
      });
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    const paintObj = findPaintObjectAt(world.x, world.y);
    if (paintObj) {
      runtime.selectedPaintObjectId = paintObj.id;
      runtime.selectedTokenId = null;
      runtime.selectedWallId = null;
      runtime.selectedLightId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      pushPaintHistory();
      activePaintDrags.set(e.pointerId, {
        id: paintObj.id,
        lastX: world.x,
        lastY: world.y,
        moved: false,
      });
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    const isGmView = isEffectiveGmMapView();
    const door = findWallAt(
      world.x,
      world.y,
      'door',
      isGmView ? undefined : isDoorVisibleToPlayers
    );
    if (door && (!door.secret || door.revealed || isGmView)) {
      runtime.selectedWallId = door.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedLightId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      activeWallDrags.set(e.pointerId, {
        primaryId: door.id,
        isDoor: true,
        startWorldX: world.x,
        startWorldY: world.y,
        moved: false,
        snapshots: [{ ...door }],
        priorGroupIds: [],
      });
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    const autoHit = findAutomationAt(world.x, world.y);
    if (autoHit) {
      runtime.selectedAutomationId = autoHit.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedLightId = null;
      runtime.selectedMapObjectId = null;
      if (isGmView) {
        activeAutomationDrags.set(e.pointerId, {
          id: autoHit.id,
          lastX: world.x,
          lastY: world.y,
          moved: false,
        });
      }
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    const wall = isGmView ? findWallAt(world.x, world.y, 'wall') : null;
    if (wall) {
      runtime.selectedWallId = wall.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedLightId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      if (isGmView) {
        const selectedGroup = getSelectedWalls();
        const priorGroupIds = isGroupedId(wall.groupId) ? [wall.groupId] : [];
        activeWallDrags.set(e.pointerId, {
          primaryId: wall.id,
          isDoor: false,
          startWorldX: world.x,
          startWorldY: world.y,
          moved: false,
          snapshots: selectedGroup.map((seg) => ({ ...seg })),
          priorGroupIds,
        });
      }
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    const mapObj = findMapObjectAt(world.x, world.y);
    if (mapObj) {
      runtime.selectedMapObjectId = mapObj.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedLightId = null;
      runtime.selectedAutomationId = null;
      if (!mapObj.locked) {
        activeMapObjectDrags.set(e.pointerId, {
          id: mapObj.id,
          lastX: world.x,
          lastY: world.y,
          moved: false,
        });
      }
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    const tpl = findSpellTemplateAt(world.x, world.y);
    if (tpl) {
      runtime.selectedTemplateId = tpl.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedLightId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      runtime.aoeSizeFt = tpl.sizeFt;
      if (toolsAoeSizeSlider) toolsAoeSizeSlider.value = String(tpl.sizeFt);
      if (toolsAoeSizeVal) toolsAoeSizeVal.textContent = `${tpl.sizeFt} ft`;
      activeTemplateDrags.set(e.pointerId, {
        id: tpl.id,
        offsetX: tpl.x - world.x,
        offsetY: tpl.y - world.y,
        moved: false,
      });
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }

    if (
      isGmView &&
      (lighting.enabled || runtime.selectedAmbientZoneId !== null)
    ) {
      const zoneHit = findAmbientZoneAt(world.x, world.y);
      if (zoneHit) {
        runtime.selectedAmbientZoneId = zoneHit.id;
        runtime.selectedTokenId = null;
        runtime.selectedPaintObjectId = null;
        runtime.selectedWallId = null;
        runtime.selectedLightId = null;
        runtime.selectedAutomationId = null;
        runtime.selectedMapObjectId = null;
        runtime.selectedTemplateId = null;
        activeAmbientZoneDrags.set(e.pointerId, {
          id: zoneHit.id,
          lastX: world.x,
          lastY: world.y,
          moved: false,
        });
        lightingCtrl?.syncUI();
        automationsCtrl?.syncUI();
        objectsCtrl?.syncUI();
        objectBar?.sync(false);
        draw();
        return;
      }
    }

    if (
      runtime.selectedTokenId !== null ||
      runtime.selectedPaintObjectId !== null ||
      runtime.selectedWallId !== null ||
      runtime.selectedLightId !== null ||
      runtime.selectedAmbientZoneId !== null ||
      runtime.selectedAutomationId !== null ||
      runtime.selectedMapObjectId !== null ||
      runtime.selectedTemplateId !== null
    ) {
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedLightId = null;
      runtime.selectedAmbientZoneId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      runtime.selectedTemplateId = null;
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
    }
    navPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
});

canvas.addEventListener('pointermove', (e: PointerEvent) => {
  if (activeWallHandleDrag && activeWallHandleDrag.pointerId === e.pointerId) {
    const world = screenToWorld(e.clientX, e.clientY);
    updateWallHandleDrag(activeWallHandleDrag, world.x, world.y, e.shiftKey);
    invalidateLosCache();
    objectBar?.sync(false);
    draw();
    return;
  }

  if (activeGizmoDrag && activeGizmoDrag.pointerId === e.pointerId) {
    const world = screenToWorld(e.clientX, e.clientY);
    updateGizmoDrag(activeGizmoDrag, world.x, world.y);
    if (
      activeGizmoDrag.targetKind === 'automation' ||
      activeGizmoDrag.targetKind === 'map-object'
    ) {
      objectBar?.sync(false);
    }
    draw();
    return;
  }

  if (runtime.activeTool === 'paint') {
    const world = screenToWorld(e.clientX, e.clientY);
    runtime.cursorWorldPos = world;
    handlePaintPointerMove(e, world);
    if (paintState.tool === 'erase') {
      draw();
    }
    return;
  }

  if (runtime.pendingTemplateDraft?.dragging) {
    const world = screenToWorld(e.clientX, e.clientY);
    runtime.cursorWorldPos = world;
    const d = runtime.pendingTemplateDraft;
    if (d.kind === 'radius' || d.kind === 'cube') {
      const origin = snapTemplateOrigin(d.kind, d.sizeFt, world.x, world.y);
      d.x = origin.x;
      d.y = origin.y;
    } else {
      const dx = world.x - d.x;
      const dy = world.y - d.y;
      if (Math.hypot(dx, dy) > 4) {
        let ang = Math.atan2(dy, dx);
        if (d.kind === 'cone' && !e.shiftKey) {
          ang = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
        } else if (d.kind === 'line' && e.shiftKey) {
          ang = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
        }
        d.angleRad = ang;
      }
    }
    draw();
    return;
  }

  if (isAoeTool(runtime.activeTool)) {
    runtime.cursorWorldPos = screenToWorld(e.clientX, e.clientY);
    draw();
    return;
  }

  if (runtime.draftAmbientZone) {
    const world = screenToWorld(e.clientX, e.clientY);
    runtime.draftAmbientZone.curX = world.x;
    runtime.draftAmbientZone.curY = world.y;
    draw();
    return;
  }

  if (runtime.activeTool === 'place-light') {
    runtime.cursorWorldPos = screenToWorld(e.clientX, e.clientY);
    draw();
    return;
  }

  if (
    runtime.activeTool === 'place-automation' &&
    runtime.pendingAutomationDraft
  ) {
    const world = screenToWorld(e.clientX, e.clientY);
    runtime.cursorWorldPos = world;
    runtime.pendingAutomationDraft.currentWorld = world;
    draw();
    return;
  }

  if (runtime.draftWall && runtime.draftWall.pointerId === e.pointerId) {
    const world = screenToWorld(e.clientX, e.clientY);
    const dw = runtime.draftWall;
    if (dw.type === 'door') {
      const pt = snapDoorPoint(
        world.x,
        world.y,
        e.shiftKey ? { x: dw.x1, y: dw.y1 } : undefined
      );
      dw.x2 = pt.x;
      dw.y2 = pt.y;
    } else if (dw.drawMode === 'rect' || dw.drawMode === 'ellipse') {
      const snap = snapPointToWalls(world.x, world.y);
      runtime.wallSnapPreview =
        snap.snapped && snap.kind
          ? { x: snap.x, y: snap.y, kind: snap.kind }
          : null;
      const box = resolveConstrainedBoxCorners(
        dw.x1,
        dw.y1,
        snap.x,
        snap.y,
        e.shiftKey
      );
      dw.x2 = box.x2;
      dw.y2 = box.y2;
    } else {
      let tx = world.x;
      let ty = world.y;
      if (e.shiftKey) {
        const c = constrainLineAngle(dw.x1, dw.y1, tx, ty);
        tx = c.x;
        ty = c.y;
      }
      const snap = snapPointToWalls(tx, ty);
      runtime.wallSnapPreview =
        snap.snapped && snap.kind
          ? { x: snap.x, y: snap.y, kind: snap.kind }
          : null;
      dw.x2 = snap.x;
      dw.y2 = snap.y;
    }
    draw();
    return;
  }

  if (runtime.activeTool === 'los-wall' && runtime.wallChain) {
    const world = screenToWorld(e.clientX, e.clientY);
    const pts = runtime.wallChain.points;
    const first = pts[0];
    const last = pts[pts.length - 1];
    let tx = world.x;
    let ty = world.y;
    if (e.shiftKey) {
      const c = constrainLineAngle(last.x, last.y, tx, ty);
      tx = c.x;
      ty = c.y;
    }
    const snap = snapPointToWalls(tx, ty, {
      extraPoints: pts.length >= 2 ? [first] : undefined,
    });
    runtime.wallSnapPreview =
      snap.snapped && snap.kind
        ? { x: snap.x, y: snap.y, kind: snap.kind }
        : null;
    runtime.wallChain.previewEnd = { x: snap.x, y: snap.y };
    draw();
    return;
  }

  if (
    (runtime.activeTool === 'los-wall' ||
      runtime.activeTool === 'los-door' ||
      runtime.activeTool === 'los-secret-door') &&
    e.buttons === 0
  ) {
    const world = screenToWorld(e.clientX, e.clientY);
    const forceDoorSnap = runtime.activeTool !== 'los-wall';
    const snap = snapPointToWalls(world.x, world.y, {
      forceSnap: forceDoorSnap,
    });
    const nextIndicator =
      snap.snapped && snap.kind
        ? { x: snap.x, y: snap.y, kind: snap.kind }
        : null;
    const prevIndicator = runtime.wallSnapPreview;
    const changed =
      Boolean(nextIndicator) !== Boolean(prevIndicator) ||
      (nextIndicator &&
        prevIndicator &&
        (nextIndicator.x !== prevIndicator.x ||
          nextIndicator.y !== prevIndicator.y ||
          nextIndicator.kind !== prevIndicator.kind));
    if (changed) {
      runtime.wallSnapPreview = nextIndicator;
      draw();
    }
    return;
  }

  if (runtime.activeTool === 'los-erase' && e.buttons > 0) {
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = findWallAt(world.x, world.y);
    if (hit) {
      eraseWallSegment(hit);
    }
    return;
  }

  const fogStroke = activeFogStrokes.get(e.pointerId);
  if (fogStroke) {
    const world = screenToWorld(e.clientX, e.clientY);
    paintFogLine(fogStroke.x, fogStroke.y, world.x, world.y);
    runtime.fogDirty = true;
    fogStroke.x = world.x;
    fogStroke.y = world.y;
    draw();
    return;
  }

  const ruler = activeRulers.get(e.pointerId);
  if (ruler) {
    const world = screenToWorld(e.clientX, e.clientY);
    const cell = worldToCell(world.x, world.y);
    ruler.endCol = cell.col;
    ruler.endRow = cell.row;
    draw();
    return;
  }

  const drag = activeDrags.get(e.pointerId);
  if (drag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const prevX = drag.token.x;
    const prevY = drag.token.y;
    const nextX = world.x + drag.offsetX;
    const nextY = world.y + drag.offsetY;
    drag.token.x = nextX;
    drag.token.y = nextY;
    invalidateLosCache();
    if (
      evaluateTokenMoveAutomations(
        drag.token,
        prevX,
        prevY,
        nextX,
        nextY,
        e.pointerId
      )
    ) {
      objectBar?.sync(true);
      automationsCtrl?.syncUI();
      draw();
      return;
    }
    draw();
    sendTokenMoveDelta(drag.token.id, drag.token.x, drag.token.y, true);
    return;
  }

  const aDrag = activeAutomationDrags.get(e.pointerId);
  if (aDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const dx = world.x - aDrag.lastX;
    const dy = world.y - aDrag.lastY;
    const auto = automations.find((a) => a.id === aDrag.id);
    if (auto && (dx !== 0 || dy !== 0)) {
      const sh = auto.shape;
      if (
        sh.kind === 'point' ||
        sh.kind === 'rect' ||
        sh.kind === 'circle' ||
        sh.kind === 'cone'
      ) {
        sh.x += dx;
        sh.y += dy;
        aDrag.moved = true;
      } else if (sh.kind === 'line') {
        sh.x1 += dx;
        sh.y1 += dy;
        sh.x2 += dx;
        sh.y2 += dy;
        aDrag.moved = true;
      }
      aDrag.lastX = world.x;
      aDrag.lastY = world.y;
      objectBar?.sync(false);
      draw();
    }
    return;
  }

  const tDrag = activeTemplateDrags.get(e.pointerId);
  if (tDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const tpl = spellTemplates.find((t) => t.id === tDrag.id);
    if (tpl) {
      const rawX = world.x + tDrag.offsetX;
      const rawY = world.y + tDrag.offsetY;
      const snapped = snapTemplateOrigin(tpl.kind, tpl.sizeFt, rawX, rawY);
      if (snapped.x !== tpl.x || snapped.y !== tpl.y) {
        tpl.attachedTokenId = null;
        tpl.x = snapped.x;
        tpl.y = snapped.y;
        tDrag.moved = true;
        draw();
      }
    }
    return;
  }

  const azDrag = activeAmbientZoneDrags.get(e.pointerId);
  if (azDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const dx = world.x - azDrag.lastX;
    const dy = world.y - azDrag.lastY;
    const zone = lighting.zones.find((z) => z.id === azDrag.id);
    if (zone && (dx !== 0 || dy !== 0)) {
      zone.x += dx;
      zone.y += dy;
      azDrag.moved = true;
      azDrag.lastX = world.x;
      azDrag.lastY = world.y;
      invalidateLosCache();
      draw();
    }
    return;
  }

  const mDrag = activeMapObjectDrags.get(e.pointerId);
  if (mDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const dx = world.x - mDrag.lastX;
    const dy = world.y - mDrag.lastY;
    const obj = mapObjects.find((o) => o.id === mDrag.id);
    if (obj && !obj.locked && (dx !== 0 || dy !== 0)) {
      obj.x += dx;
      obj.y += dy;
      mDrag.moved = true;
      mDrag.lastX = world.x;
      mDrag.lastY = world.y;
      objectBar?.sync(false);
      draw();
    }
    return;
  }

  const pDrag = activePaintDrags.get(e.pointerId);
  if (pDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const dx = world.x - pDrag.lastX;
    const dy = world.y - pDrag.lastY;
    if (dx !== 0 || dy !== 0) {
      movePaintObject(pDrag.id, dx, dy);
      pDrag.lastX = world.x;
      pDrag.lastY = world.y;
      pDrag.moved = true;
      draw();
    }
    return;
  }

  const lDrag = activeLightDrags.get(e.pointerId);
  if (lDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const light = lights.find((l) => l.id === lDrag.id);
    if (light) {
      light.x = world.x + lDrag.offsetX;
      light.y = world.y + lDrag.offsetY;
      lDrag.moved = true;
      invalidateLosCache();
      draw();
    }
    return;
  }

  const wDrag = activeWallDrags.get(e.pointerId);
  if (wDrag) {
    const world = screenToWorld(e.clientX, e.clientY);
    const rawDx = world.x - wDrag.startWorldX;
    const rawDy = world.y - wDrag.startWorldY;
    if (
      runtime.currentUser?.role === 'gm' &&
      (wDrag.moved || Math.hypot(rawDx, rawDy) > 3 / camera.zoom)
    ) {
      const { dx, dy, indicator } = wDrag.isDoor
        ? { dx: rawDx, dy: rawDy, indicator: null }
        : snapWallTranslation(wDrag.snapshots, rawDx, rawDy);
      runtime.wallSnapPreview = indicator;

      for (const snap of wDrag.snapshots) {
        const wall = walls.find((w) => w.id === snap.id);
        if (!wall) continue;
        wall.x1 = snap.x1 + dx;
        wall.y1 = snap.y1 + dy;
        wall.x2 = snap.x2 + dx;
        wall.y2 = snap.y2 + dy;
        if (typeof snap.mx === 'number' && typeof snap.my === 'number') {
          wall.mx = snap.mx + dx;
          wall.my = snap.my + dy;
        }
      }
      wDrag.moved = true;
      invalidateLosCache();
      draw();
    }
    return;
  }

  // Hover cursor feedback over handles & draggable automations when idle in Select tool
  if (runtime.activeTool === 'select' && e.buttons === 0 && navPointers.size === 0) {
    const world = screenToWorld(e.clientX, e.clientY);
    const handleHover = hitTestWallHandle(world.x, world.y);
    if (handleHover) {
      canvas.style.cursor = 'grab';
    } else {
      const gizmoHover = hitTestGizmoHandle(world.x, world.y);
      if (gizmoHover === 'rotate') {
        canvas.style.cursor = 'grab';
      } else if (gizmoHover === 'nw' || gizmoHover === 'se') {
        canvas.style.cursor = 'nwse-resize';
      } else if (gizmoHover === 'ne' || gizmoHover === 'sw') {
        canvas.style.cursor = 'nesw-resize';
      } else if (isEffectiveGmMapView() && findAutomationAt(world.x, world.y)) {
        canvas.style.cursor = 'move';
      } else {
        canvas.style.cursor = '';
      }
    }
  }

  const prev = navPointers.get(e.pointerId);
  if (!prev) return;

  if (navPointers.size === 1) {
    camera.x += e.clientX - prev.x;
    camera.y += e.clientY - prev.y;
    navPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    draw();
  } else if (navPointers.size === 2) {
    const ptsBefore = Array.from(navPointers.values());
    const oldMidX = (ptsBefore[0].x + ptsBefore[1].x) / 2;
    const oldMidY = (ptsBefore[0].y + ptsBefore[1].y) / 2;
    const oldDist = Math.hypot(
      ptsBefore[1].x - ptsBefore[0].x,
      ptsBefore[1].y - ptsBefore[0].y
    );

    navPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const ptsAfter = Array.from(navPointers.values());
    const newMidX = (ptsAfter[0].x + ptsAfter[1].x) / 2;
    const newMidY = (ptsAfter[0].y + ptsAfter[1].y) / 2;
    const newDist = Math.hypot(
      ptsAfter[1].x - ptsAfter[0].x,
      ptsAfter[1].y - ptsAfter[0].y
    );

    camera.x += newMidX - oldMidX;
    camera.y += newMidY - oldMidY;

    if (oldDist > 0) {
      zoomAt(newMidX, newMidY, camera.zoom * (newDist / oldDist));
    }

    draw();
  }
});

function endDrag(e: PointerEvent): void {
  if (activeWallHandleDrag && activeWallHandleDrag.pointerId === e.pointerId) {
    const finished = activeWallHandleDrag;
    activeWallHandleDrag = null;
    canvas.style.cursor = '';
    const changed = finishWallHandleDrag(finished);
    syncUpdatedWalls(changed);
    invalidateLosCache();
    objectBar?.sync(false);
    draw();
    return;
  }

  if (activeGizmoDrag && activeGizmoDrag.pointerId === e.pointerId) {
    const finished = activeGizmoDrag;
    activeGizmoDrag = null;
    if (finished.targetKind === 'token') {
      const tok = tokens.find((t) => t.id === finished.targetId);
      if (tok && canControlToken(tok)) {
        sendSyncAction({
          action: 'token:move',
          id: tok.id,
          x: Math.round(tok.x * 10) / 10,
          y: Math.round(tok.y * 10) / 10,
          ...(typeof tok.size === 'number'
            ? { size: Math.round(tok.size * 10) / 10 }
            : {}),
          ...(typeof tok.rotation === 'number'
            ? { rotation: Math.round(tok.rotation * 1000) / 1000 }
            : {}),
          dragging: false,
        });
      }
    } else if (finished.targetKind === 'paint') {
      markPaintChanged();
    } else if (finished.targetKind === 'automation') {
      syncAutomationsToServer();
      automationsCtrl?.syncUI();
      objectBar?.sync(false);
    } else if (finished.targetKind === 'map-object') {
      syncMapObjectsToServer();
      objectsCtrl?.syncUI();
      objectBar?.sync(false);
    }
    draw();
    return;
  }

  if (runtime.activeTool === 'paint') {
    handlePaintPointerUp(e, screenToWorld(e.clientX, e.clientY));
    return;
  }

  if (
    runtime.activeTool === 'place-automation' &&
    runtime.pendingAutomationDraft?.startWorld
  ) {
    const draft = runtime.pendingAutomationDraft;
    const start = draft.startWorld!;
    const end = screenToWorld(e.clientX, e.clientY);
    let shape: AutomationShape;

    if (draft.shapeKind === 'rect') {
      if (e.altKey) {
        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const w = Math.max(grid.size * 0.5, Math.abs(end.x - start.x));
        const h = Math.max(grid.size * 0.5, Math.abs(end.y - start.y));
        shape = { kind: 'rect', x, y, w, h };
      } else {
        const c1 = Math.floor(( Math.min(start.x, end.x) - grid.offsetX) / grid.size);
        const r1 = Math.floor(( Math.min(start.y, end.y) - grid.offsetY) / grid.size);
        const c2 = Math.floor(( Math.max(start.x, end.x) - grid.offsetX) / grid.size);
        const r2 = Math.floor(( Math.max(start.y, end.y) - grid.offsetY) / grid.size);
        shape = {
          kind: 'rect',
          x: c1 * grid.size + grid.offsetX,
          y: r1 * grid.size + grid.offsetY,
          w: Math.max(1, c2 - c1 + 1) * grid.size,
          h: Math.max(1, r2 - r1 + 1) * grid.size,
        };
      }
    } else if (draft.shapeKind === 'cone') {
      const ang =
        Math.hypot(end.x - start.x, end.y - start.y) > 4
          ? Math.atan2(end.y - start.y, end.x - start.x)
          : 0;
      shape = {
        kind: 'cone',
        x: start.x,
        y: start.y,
        radiusFt: draft.radiusFt || 15,
        angleRad: ang,
      };
    } else {
      const x2 =
        Math.hypot(end.x - start.x, end.y - start.y) >= 12
          ? end.x
          : start.x + grid.size * 2;
      const y2 =
        Math.hypot(end.x - start.x, end.y - start.y) >= 12 ? end.y : start.y;
      shape = {
        kind: 'line',
        x1: start.x,
        y1: start.y,
        x2,
        y2,
        widthFt: draft.widthFt || 5,
      };
    }

    automationsCtrl?.createAutomationFromPlacement(shape, draft.templateKey);
    setActiveTool('select');
    objectBar?.sync(true);
    return;
  }

  if (
    activeChainPress &&
    activeChainPress.pointerId === e.pointerId &&
    runtime.wallChain &&
    runtime.wallChain.points.length === 1
  ) {
    const press = activeChainPress;
    activeChainPress = null;
    const world = screenToWorld(e.clientX, e.clientY);
    let tx = world.x;
    let ty = world.y;
    if (e.shiftKey) {
      const c = constrainLineAngle(press.startX, press.startY, tx, ty);
      tx = c.x;
      ty = c.y;
    }
    const snap = snapPointToWalls(tx, ty);
    if (Math.hypot(snap.x - press.startX, snap.y - press.startY) >= 12) {
      const nextGrp = commitWallSpecs(
        [
          {
            x1: press.startX,
            y1: press.startY,
            x2: snap.x,
            y2: snap.y,
            mx: null,
            my: null,
          },
        ],
        runtime.wallChain.groupId
      );
      if (nextGrp) runtime.wallChain.groupId = nextGrp;
      runtime.wallChain.points.push({ x: snap.x, y: snap.y });
      runtime.wallChain.previewEnd = { x: snap.x, y: snap.y };
      draw();
    }
    return;
  }

  if (runtime.draftWall && runtime.draftWall.pointerId === e.pointerId) {
    const dw = runtime.draftWall;
    runtime.draftWall = null;
    runtime.wallSnapPreview = null;

    if (dw.type === 'wall') {
      const mode = dw.drawMode ?? 'line';
      let specs: NewWallSpec[] = [];
      if (mode === 'rect') {
        specs = buildRectWallSpecs(dw.x1, dw.y1, dw.x2, dw.y2);
      } else if (mode === 'ellipse') {
        specs = buildEllipseWallSpecs(dw.x1, dw.y1, dw.x2, dw.y2);
      } else if (Math.hypot(dw.x2 - dw.x1, dw.y2 - dw.y1) >= 6) {
        specs = [
          { x1: dw.x1, y1: dw.y1, x2: dw.x2, y2: dw.y2, mx: null, my: null },
        ];
      }
      if (specs.length > 0) {
        commitWallSpecs(specs);
      }
      draw();
      return;
    }

    if (Math.hypot(dw.x2 - dw.x1, dw.y2 - dw.y1) >= 6) {
      const isSecret = runtime.activeTool === 'los-secret-door';
      const snapDist = 14 / camera.zoom;
      const hostWall = walls.find((w) => {
        if (w.type !== 'wall') return false;
        const p1 = projectPointOnWall(dw.x1, dw.y1, w);
        const p2 = projectPointOnWall(dw.x2, dw.y2, w);
        return (
          p1.dist <= snapDist &&
          p2.dist <= snapDist &&
          Math.abs(p2.t - p1.t) > 0.02
        );
      });

      if (hostWall) {
        const p1 = projectPointOnWall(dw.x1, dw.y1, hostWall);
        const p2 = projectPointOnWall(dw.x2, dw.y2, hostWall);
        const first = p1.t <= p2.t ? p1 : p2;
        const second = p1.t <= p2.t ? p2 : p1;

        const leftPiece =
          first.t > 0.02 ? sliceWallParametric(hostWall, 0, first.t) : null;
        const rightPiece =
          second.t < 0.98 ? sliceWallParametric(hostWall, second.t, 1) : null;

        // Remove hostWall first so remaining group connectivity is evaluated cleanly
        const hostIdx = walls.indexOf(hostWall);
        if (hostIdx !== -1) walls.splice(hostIdx, 1);
        sendSyncAction({ action: 'wall:delete', id: hostWall.id });

        if (isGroupedId(hostWall.groupId)) {
          const splitChanges = reconcileGroupAfterRemoval([hostWall.groupId]);
          syncUpdatedWalls(splitChanges);
        }

        if (leftPiece) {
          commitWallSpecs([leftPiece]);
        }

        // Doors are always separate objects (groupId: null)
        sendSyncAction({
          action: 'wall:add',
          wallType: 'door',
          secret: isSecret,
          x1: first.x,
          y1: first.y,
          x2: second.x,
          y2: second.y,
          groupId: null,
        });

        if (rightPiece) {
          commitWallSpecs([rightPiece]);
        }

        invalidateLosCache();
        draw();
        return;
      }

      sendSyncAction({
        action: 'wall:add',
        wallType: 'door',
        secret: isSecret,
        x1: dw.x1,
        y1: dw.y1,
        x2: dw.x2,
        y2: dw.y2,
        groupId: null,
      });
    }
    draw();
    return;
  }

  if (activeRulers.delete(e.pointerId)) {
    draw();
    return;
  }

  if (activeFogStrokes.delete(e.pointerId)) {
    scheduleSave();
    return;
  }

  navPointers.delete(e.pointerId);

  const drag = activeDrags.get(e.pointerId);
  if (drag) {
    const preSnapX = drag.token.x;
    const preSnapY = drag.token.y;
    snapToGrid(drag.token);
    activeDrags.delete(e.pointerId);
    evaluateTokenMoveAutomations(
      drag.token,
      preSnapX,
      preSnapY,
      drag.token.x,
      drag.token.y
    );
    invalidateLosCache();
    objectBar?.sync(true);
    automationsCtrl?.syncUI();
    refreshAllOpenCharacterSheets();
    draw();
    sendTokenMoveDelta(drag.token.id, drag.token.x, drag.token.y, false);
    return;
  }

  const aDrag = activeAutomationDrags.get(e.pointerId);
  if (aDrag) {
    activeAutomationDrags.delete(e.pointerId);
    if (aDrag.moved) {
      syncAutomationsToServer();
      objectBar?.sync(true);
    }
    return;
  }

  if (runtime.pendingTemplateDraft?.dragging) {
    const d = runtime.pendingTemplateDraft;
    runtime.pendingTemplateDraft = null;
    const color =
      d.kind === 'cone'
        ? '#f97316'
        : d.kind === 'radius'
          ? '#ef4444'
          : d.kind === 'cube'
            ? '#22c55e'
            : '#38bdf8';
    const created: SpellTemplate = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      kind: d.kind,
      x: d.x,
      y: d.y,
      sizeFt: d.sizeFt,
      angleRad: d.angleRad,
      color,
      opacity: 1,
      clipWalls: true,
      attachedTokenId: null,
      roundsRemaining: null,
      ownerId: runtime.currentUser?.id ?? null,
    };
    spellTemplates.push(created);
    runtime.selectedTemplateId = created.id;
    runtime.selectedTokenId = null;
    runtime.selectedPaintObjectId = null;
    runtime.selectedWallId = null;
    runtime.selectedLightId = null;
    runtime.selectedAutomationId = null;
    runtime.selectedMapObjectId = null;
    syncTemplatesToServer();
    setActiveTool('select');
    objectBar?.sync(true);
    draw();
    return;
  }

  const tDrag = activeTemplateDrags.get(e.pointerId);
  if (tDrag) {
    activeTemplateDrags.delete(e.pointerId);
    if (tDrag.moved) {
      syncTemplatesToServer();
      objectBar?.sync(true);
    }
    return;
  }

  if (runtime.draftAmbientZone) {
    const d = runtime.draftAmbientZone;
    runtime.draftAmbientZone = null;
    const b = resolveDraftAmbientZoneBounds(d);
    if (b.w >= 12 && b.h >= 12) {
      const newZone = {
        id: Date.now() + Math.floor(Math.random() * 1000),
        name: `Zone ${lighting.zones.length + 1}`,
        shape: d.shape,
        ambient: d.ambient,
        enabled: true,
        x: Math.round(b.x * 10) / 10,
        y: Math.round(b.y * 10) / 10,
        w: Math.round(b.w * 10) / 10,
        h: Math.round(b.h * 10) / 10,
      };
      lighting.zones.push(newZone);
      if (!lighting.enabled && runtime.currentUser?.role === 'gm') {
        lighting.enabled = true;
      }
      runtime.selectedAmbientZoneId = newZone.id;
      runtime.selectedTokenId = null;
      runtime.selectedPaintObjectId = null;
      runtime.selectedWallId = null;
      runtime.selectedLightId = null;
      runtime.selectedAutomationId = null;
      runtime.selectedMapObjectId = null;
      runtime.selectedTemplateId = null;
      invalidateLosCache();
      sendSyncAction({
        action: 'lighting:update',
        lighting: {
          enabled: lighting.enabled,
          ambient: lighting.ambient,
          zones: lighting.zones,
        },
      });
      setActiveTool('select');
      lightingCtrl?.syncUI();
      draw();
    } else {
      draw();
    }
    return;
  }

  const azDrag = activeAmbientZoneDrags.get(e.pointerId);
  if (azDrag) {
    activeAmbientZoneDrags.delete(e.pointerId);
    if (azDrag.moved) {
      invalidateLosCache();
      sendSyncAction({
        action: 'lighting:update',
        lighting: {
          enabled: lighting.enabled,
          ambient: lighting.ambient,
          zones: lighting.zones,
        },
      });
    }
    return;
  }

  const mDrag = activeMapObjectDrags.get(e.pointerId);
  if (mDrag) {
    activeMapObjectDrags.delete(e.pointerId);
    if (mDrag.moved) {
      syncMapObjectsToServer();
      objectBar?.sync(true);
    }
    return;
  }

  const pDrag = activePaintDrags.get(e.pointerId);
  if (pDrag) {
    activePaintDrags.delete(e.pointerId);
    if (pDrag.moved) {
      markPaintChanged();
    }
    return;
  }

  const lDrag = activeLightDrags.get(e.pointerId);
  if (lDrag) {
    activeLightDrags.delete(e.pointerId);
    if (lDrag.moved) {
      sendSyncAction({ action: 'lights:sync', lights });
      objectBar?.sync(true);
    }
    return;
  }

  const wDrag = activeWallDrags.get(e.pointerId);
  if (wDrag) {
    activeWallDrags.delete(e.pointerId);
    runtime.wallSnapPreview = null;
    const wall = walls.find((w) => w.id === wDrag.primaryId);
    if (wall) {
      if (wDrag.moved) {
        const movedWalls = wDrag.snapshots
          .map((snap) => walls.find((w) => w.id === snap.id))
          .filter((w): w is WallSegment => Boolean(w));
        const changed = reconcileAfterWallsEdited(
          movedWalls,
          wDrag.priorGroupIds
        );
        syncUpdatedWalls(changed);
        objectBar?.sync(true);
        draw();
      } else if (wDrag.isDoor) {
        const canToggleDoor =
          rulesConfig.allowPlayerDoors ||
          runtime.currentUser?.role !== 'player';
        if (canToggleDoor) {
          if (!wall.open && evaluateDoorInteractionAutomations(wall)) {
            objectBar?.sync(false);
            automationsCtrl?.syncUI();
            draw();
            return;
          }
          wall.open = !wall.open;
          invalidateLosCache();
          objectBar?.sync(false);
          draw();
          sendSyncAction({ action: 'door:toggle', id: wall.id });
        }
      }
    }
    return;
  }
}

canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('lostpointercapture', endDrag);
canvas.addEventListener('pointerleave', () => {
  if (
    (runtime.activeTool === 'place-light' || runtime.activeTool === 'paint') &&
    runtime.cursorWorldPos
  ) {
    runtime.cursorWorldPos = null;
    draw();
  }
  if (!runtime.draftWall && !runtime.wallChain && runtime.wallSnapPreview) {
    runtime.wallSnapPreview = null;
    draw();
  }
});

canvas.addEventListener('contextmenu', (e: MouseEvent) => {
  if (
    activeDrags.size > 0 ||
    navPointers.size > 0 ||
    runtime.activeTool === 'select' ||
    runtime.activeTool === 'paint' ||
    runtime.activeTool === 'place-light' ||
    runtime.activeTool === 'los-wall'
  ) {
    e.preventDefault();
  }
});

canvas.addEventListener('dblclick', (e: MouseEvent) => {
  if (runtime.activeTool === 'los-wall' && runtime.wallChain) {
    runtime.wallChain = null;
    activeChainPress = null;
    runtime.wallSnapPreview = null;
    draw();
    return;
  }
  if (runtime.activeTool !== 'select') return;
  const world = screenToWorld(e.clientX, e.clientY);

  // Double-clicking a bent wall's midpoint handle straightens it
  const handleHit = hitTestWallHandle(world.x, world.y);
  if (handleHit && handleHit.part === 'mid') {
    const w = walls.find((seg) => seg.id === handleHit.wallId);
    if (w && isWallCurved(w)) {
      w.mx = null;
      w.my = null;
      invalidateLosCache();
      syncUpdatedWalls([w]);
      objectBar?.sync(false);
      draw();
      return;
    }
  }

  const hit = findTokenAt(world.x, world.y, isTokenVisibleToPlayers);
  if (hit?.characterId && canControlToken(hit)) {
    void api
      .getCharacter(hit.characterId)
      .then(({ character }) => {
        characterCacheById.set(character.id, character);
        openCharacterSheet(character, characterSheetCallbacks, hit.id);
      })
      .catch(() => {});
    return;
  }

  const autoHit = findAutomationAt(world.x, world.y);
  if (autoHit) {
    if (isEffectiveGmMapView()) {
      automationsCtrl?.openEditorFor(autoHit);
    } else {
      const myTok =
        (runtime.selectedTokenId !== null
          ? tokens.find(
              (t) => t.id === runtime.selectedTokenId && canControlToken(t)
            )
          : undefined) ??
        tokens.find(
          (t) =>
            runtime.currentUser &&
            Array.isArray(t.controlledBy) &&
            t.controlledBy.includes(runtime.currentUser.id)
        ) ??
        tokens.find(
          (t) =>
            runtime.currentUser &&
            t.ownerId === runtime.currentUser.id &&
            isPcToken(t)
        ) ??
        tokens.find((t) => canControlToken(t)) ??
        null;
      triggerAutomationNow(autoHit, myTok);
    }
  }
});

function deleteSelectedItem(): boolean {
  if (deletePaintSelection()) {
    objectBar?.sync(false);
    return true;
  }
  if (runtime.selectedTokenId !== null) {
    const selTok = tokens.find((t) => t.id === runtime.selectedTokenId);
    if (!selTok || !canControlToken(selTok)) return false;
    sendSyncAction({ action: 'token:delete', id: runtime.selectedTokenId });
    runtime.selectedTokenId = null;
    objectBar?.sync(false);
    draw();
    return true;
  }
  if (runtime.selectedWallId !== null) {
    if (runtime.currentUser?.role !== 'gm') return false;
    const toDelete = getSelectedWalls();
    const deleteIds = toDelete.map((w) => w.id);
    const removedGroups = new Set<string>();
    for (const w of toDelete) {
      if (w.type === 'wall' && isGroupedId(w.groupId)) {
        removedGroups.add(w.groupId);
      }
      const idx = walls.indexOf(w);
      if (idx !== -1) walls.splice(idx, 1);
    }
    runtime.selectedWallId = null;
    if (deleteIds.length === 1) {
      sendSyncAction({ action: 'wall:delete', id: deleteIds[0] });
    } else if (deleteIds.length > 1) {
      sendSyncAction({ action: 'wall:delete-many', ids: deleteIds });
    }
    if (removedGroups.size > 0) {
      const updated = reconcileGroupAfterRemoval(removedGroups);
      syncUpdatedWalls(updated);
    }
    invalidateLosCache();
    objectBar?.sync(false);
    draw();
    return true;
  }
  if (runtime.selectedAmbientZoneId !== null) {
    if (runtime.currentUser?.role !== 'gm') return false;
    const idx = lighting.zones.findIndex(
      (z) => z.id === runtime.selectedAmbientZoneId
    );
    if (idx !== -1) {
      lighting.zones.splice(idx, 1);
      invalidateLosCache();
      sendSyncAction({
        action: 'lighting:update',
        lighting: {
          enabled: lighting.enabled,
          ambient: lighting.ambient,
          zones: lighting.zones,
        },
      });
    }
    runtime.selectedAmbientZoneId = null;
    lightingCtrl?.syncUI();
    draw();
    return true;
  }
  if (runtime.selectedLightId !== null) {
    const idx = lights.findIndex((l) => l.id === runtime.selectedLightId);
    if (idx !== -1) {
      lights.splice(idx, 1);
      sendSyncAction({ action: 'lights:sync', lights });
    }
    runtime.selectedLightId = null;
    lightingCtrl?.syncUI();
    objectBar?.sync(false);
    draw();
    return true;
  }
  if (runtime.selectedAutomationId !== null) {
    if (runtime.currentUser?.role !== 'gm') return false;
    const targetId = runtime.selectedAutomationId;
    const idx = automations.findIndex((a) => a.id === targetId);
    if (idx !== -1) {
      automations.splice(idx, 1);
      for (let i = activeVfx.length - 1; i >= 0; i--) {
        if (activeVfx[i].automationId === targetId) {
          activeVfx.splice(i, 1);
        }
      }
      syncAutomationsToServer();
    }
    runtime.selectedAutomationId = null;
    automationsCtrl?.syncUI();
    objectBar?.sync(false);
    draw();
    return true;
  }
  if (runtime.selectedTemplateId !== null) {
    const idx = spellTemplates.findIndex(
      (t) => t.id === runtime.selectedTemplateId
    );
    if (idx !== -1) {
      const tpl = spellTemplates[idx];
      const isGm = runtime.currentUser?.role === 'gm';
      const isOwner =
        tpl.ownerId === null || tpl.ownerId === runtime.currentUser?.id;
      if (!isGm && !isOwner) return false;
      spellTemplates.splice(idx, 1);
      syncTemplatesToServer();
    }
    runtime.selectedTemplateId = null;
    objectBar?.sync(false);
    draw();
    return true;
  }
  if (runtime.selectedMapObjectId !== null) {
    if (!isEffectiveGmMapView()) return false;
    const idx = mapObjects.findIndex((o) => o.id === runtime.selectedMapObjectId);
    if (idx !== -1) {
      mapObjects.splice(idx, 1);
      syncMapObjectsToServer();
    }
    runtime.selectedMapObjectId = null;
    objectsCtrl?.syncUI();
    objectBar?.sync(false);
    draw();
    return true;
  }
  return false;
}

window.addEventListener('keydown', (e: KeyboardEvent) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if (e.key === 'Escape' || e.key === 'Enter') {
    if (runtime.wallChain) {
      runtime.wallChain = null;
      activeChainPress = null;
      runtime.wallSnapPreview = null;
      draw();
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && runtime.draftWall) {
      runtime.draftWall = null;
      runtime.wallSnapPreview = null;
      draw();
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && runtime.activeTool === 'place-object') {
      runtime.pendingMapObject = null;
      setActiveTool('select');
      draw();
      e.preventDefault();
      return;
    }
  }

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (deleteSelectedItem()) {
      e.preventDefault();
      return;
    }
  }

  if (runtime.activeTool === 'select' && (e.ctrlKey || e.metaKey)) {
    const key = e.key.toLowerCase();
    const hasTextSelection = Boolean(window.getSelection()?.toString());
    if (key === 'c' && !hasTextSelection && copySelectedMapObject()) {
      e.preventDefault();
      return;
    }
    if (key === 'v' && pasteMapObject()) {
      e.preventDefault();
      lightingCtrl?.syncUI();
      automationsCtrl?.syncUI();
      objectsCtrl?.syncUI();
      objectBar?.sync(true);
      draw();
      return;
    }
  }

  if (runtime.activeTool !== 'paint') return;

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redoPaint();
    else undoPaint();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redoPaint();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
    e.preventDefault();
    copyPaintSelection();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    pastePaintSelection();
  }
});

canvas.addEventListener(
  'wheel',
  (e: WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    zoomAt(e.clientX, e.clientY, camera.zoom * factor);
    draw();
  },
  { passive: false }
);

// --- File Drop ---
mapInput.addEventListener('change', (e: Event) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) loadMapFile(file);
  mapInput.value = '';
});

window.addEventListener('dragover', (e: DragEvent) => {
  e.preventDefault();
  if (
    e.dataTransfer?.types.includes('application/x-vtt-character') ||
    e.dataTransfer?.types.includes('application/x-vtt-handout')
  ) {
    e.dataTransfer.dropEffect = 'copy';
  }
});

window.addEventListener('drop', (e: DragEvent) => {
  e.preventDefault();
  const handoutJson = e.dataTransfer?.getData('application/x-vtt-handout');
  if (handoutJson) {
    try {
      const item = JSON.parse(handoutJson) as HandoutItem;
      void handoutsCtrl.launchHandout(item, {
        x: e.clientX,
        y: e.clientY,
        fromBattlemapDrop: true,
      });
    } catch (err) {
      console.warn('Could not launch dropped handout:', err);
    }
    return;
  }
  const charJson = e.dataTransfer?.getData('application/x-vtt-character');
  if (charJson) {
    try {
      const char = JSON.parse(charJson) as Pf1eCharacter;
      const rect = canvas.getBoundingClientRect();
      const wx = (e.clientX - rect.left - camera.x) / camera.zoom;
      const wy = (e.clientY - rect.top - camera.y) / camera.zoom;
      void addCharacterToMap(char, { x: wx, y: wy });
    } catch (err) {
      console.warn('Could not drop character token:', err);
    }
    return;
  }
  const file = e.dataTransfer?.files?.[0];
  if (file) loadMapFile(file);
});

let lastViewportW = window.innerWidth;
let lastViewportH = window.innerHeight;

function handleViewportResize(): void {
  const nextW = window.innerWidth;
  const nextH = window.innerHeight;
  if (
    lastViewportW > 0 &&
    lastViewportH > 0 &&
    (nextW !== lastViewportW || nextH !== lastViewportH) &&
    camera.zoom > 0
  ) {
    // Keep the same world point centered as the viewport resizes / rotates / enters fullscreen
    const worldCx = (lastViewportW / 2 - camera.x) / camera.zoom;
    const worldCy = (lastViewportH / 2 - camera.y) / camera.zoom;
    camera.x = nextW / 2 - worldCx * camera.zoom;
    camera.y = nextH / 2 - worldCy * camera.zoom;
  }
  lastViewportW = nextW;
  lastViewportH = nextH;

  const dims = getActiveMapDimensions();
  if (dims && dims.width > 0 && dims.height > 0 && !isMapVisibleInViewport(dims)) {
    fitMapToViewport();
  }
  resizeCanvas();
}

window.addEventListener('resize', handleViewportResize);
window.addEventListener('beforeunload', () => saveActiveSceneCamera());
resizeCanvas();

// --- Floating Windows & Accordions ---
const vttBarWin = createFloatingWindow({
  title: 'VTT',
  x: Math.max(16, window.innerWidth - 520),
  y: 16,
  w: 'auto',
  h: 'auto',
  rotatable: false,
  collapsible: false,
  defaultCollapsed: false,
  storageKey: 'vtt-bar',
  resizable: false,
});
vttBarWin.win.classList.add('bar-layout', 'vtt-bar');

const vttHeaderEl = vttBarWin.win.querySelector(
  '.floating-win-header'
) as HTMLElement;
const vttTitleEl = vttBarWin.win.querySelector(
  '.floating-win-title'
) as HTMLElement;

function addBarButton(label: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'vtt-bar-btn';
  btn.textContent = label;
  vttBarWin.body.appendChild(btn);
  return btn;
}

function bindWindowToggle(
  btn: HTMLButtonElement,
  winObj: FloatingWindowInstance
): () => void {
  function sync(): void {
    winObj.setOpen(winObj.state.open);
    btn.classList.toggle('active', winObj.state.open);
  }
  btn.addEventListener('click', () => {
    winObj.state.open = !winObj.state.open;
    sync();
  });
  sync();
  return sync;
}

const vttMenuBtn = addBarButton('Menu');
const vttToolsBtn = addBarButton('Tools');
const vttCodexBtn = addBarButton('Codex');
const vttHandoutsBtn = addBarButton('Journal');
const vttCenterBtn = addBarButton('Center');
const vttFullscreenBtn = addBarButton('Full');
const vttNoUiBtn = addBarButton('No UI');
const vttLobbyBtn = addBarButton('Lobby');
const vttViewModeBtn = addBarButton('GM');
vttCenterBtn.addEventListener('click', () => resetView());

function syncFullscreenBtn(): void {
  const isFs = Boolean(document.fullscreenElement);
  vttFullscreenBtn.textContent = isFs ? 'Restore' : 'Full';
  vttFullscreenBtn.classList.toggle('active', isFs);
  vttFullscreenBtn.title = isFs
    ? 'Exit fullscreen mode'
    : 'Enter fullscreen mode';
}
vttFullscreenBtn.addEventListener('click', () => {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
  } else {
    void document.documentElement.requestFullscreen?.().catch(() => {});
  }
});
document.addEventListener('fullscreenchange', () => {
  syncFullscreenBtn();
  requestAnimationFrame(() => handleViewportResize());
});
syncFullscreenBtn();

const restoreUiBtn = document.createElement('button');
restoreUiBtn.type = 'button';
restoreUiBtn.className = 'vtt-restore-ui-btn';
restoreUiBtn.textContent = 'UI';
restoreUiBtn.title = 'Restore UI';
document.body.appendChild(restoreUiBtn);

function setNoUiMode(enabled: boolean): void {
  document.body.classList.toggle('vtt-no-ui', enabled);
  vttNoUiBtn.textContent = enabled ? 'UI' : 'No UI';
  vttNoUiBtn.classList.toggle('active', enabled);
}
vttNoUiBtn.title = 'Hide all UI elements';
vttNoUiBtn.addEventListener('click', () => {
  setNoUiMode(!document.body.classList.contains('vtt-no-ui'));
});
restoreUiBtn.addEventListener('click', () => {
  setNoUiMode(false);
});

vttViewModeBtn.style.display = 'none';
vttViewModeBtn.title = 'Toggle GM / Player map view';

const syncBadge = document.createElement('span');
syncBadge.className = 'vtt-badge';
syncBadge.textContent = 'Auth';
syncBadge.title = 'Real-time synchronization status (click to reconnect)';
syncBadge.style.cursor = 'pointer';
syncBadge.addEventListener('click', () => {
  if (runtime.currentUser) {
    connectRealtimeSync(true);
  }
});
const vttHeaderActions = vttHeaderEl.querySelector('.floating-win-actions');
if (vttHeaderActions) {
  vttHeaderEl.insertBefore(syncBadge, vttHeaderActions);
} else {
  vttHeaderEl.appendChild(syncBadge);
}

function syncVttHeader(): void {
  const name =
    runtime.currentUser?.displayName || runtime.currentUser?.username;
  vttTitleEl.textContent = name ? `⠿ VTT · ${name}` : '⠿ VTT';
}

function applyViewModeAfterRestore(_sceneChanged = true): void {
  if (_sceneChanged) {
    void refreshActorsCharacters?.();
  }
  if (runtime.currentUser?.role !== 'gm') return;
  if (runtime.simulatePlayerView) {
    if (
      runtime.activeTool === 'fog' ||
      runtime.activeTool === 'los-wall' ||
      runtime.activeTool === 'los-door' ||
      runtime.activeTool === 'los-secret-door' ||
      runtime.activeTool === 'los-erase'
    ) {
      runtime.activeTool = 'select';
    }
    if (runtime.selectedTokenId !== null) {
      const selTok = tokens.find((t) => t.id === runtime.selectedTokenId);
      if (selTok && !isTokenVisibleToPlayers(selTok)) {
        runtime.selectedTokenId = null;
      }
    }
  }
  invalidateLosCache();
  syncFogUI();
  syncLosUI();
  lightingCtrl?.syncUI();
  renderActorsList();
  objectBar?.sync(false);
  draw();
}

setOnSceneChangedHook(applyViewModeAfterRestore);

vttViewModeBtn.addEventListener('click', () => {
  if (runtime.currentUser?.role !== 'gm') return;
  runtime.simulatePlayerView = !runtime.simulatePlayerView;

  if (runtime.simulatePlayerView) {
    if (
      runtime.activeTool === 'fog' ||
      runtime.activeTool === 'los-wall' ||
      runtime.activeTool === 'los-door' ||
      runtime.activeTool === 'los-secret-door' ||
      runtime.activeTool === 'los-erase'
    ) {
      runtime.activeTool = 'select';
    }
    runtime.selectedWallId = null;
    if (runtime.selectedTokenId !== null) {
      const selTok = tokens.find((t) => t.id === runtime.selectedTokenId);
      if (selTok && !isTokenVisibleToPlayers(selTok)) {
        runtime.selectedTokenId = null;
      }
    }
  }

  vttViewModeBtn.textContent = runtime.simulatePlayerView ? 'Player' : 'GM';
  vttViewModeBtn.classList.toggle('active', runtime.simulatePlayerView);
  invalidateLosCache();
  syncFogUI();
  syncLosUI();
  lightingCtrl?.syncUI();
  renderActorsList();
  objectBar?.sync(false);
  draw();
});

let syncMenuToggle = () => { };
let syncToolsToggle = () => { };
let syncCodexToggle = () => { };
let syncHandoutsToggle = () => { };

const menuWin = createFloatingWindow({
  title: 'Menu',
  x: 80,
  y: 90,
  w: 350,
  h: 260,
  tabs: ['Chat', 'Actors', 'Scene', 'Config'],
  closable: true,
  defaultCollapsed: true,
  storageKey: 'menu',
  onClose: () => syncMenuToggle(),
});

const toolsWin = createFloatingWindow({
  title: 'Tools',
  x: Math.min(450, Math.max(80, window.innerWidth - 320)),
  y: 90,
  w: 300,
  h: 280,
  closable: true,
  defaultCollapsed: true,
  storageKey: 'tools',
  onClose: () => syncToolsToggle(),
});

const scenePane = menuWin.tabPanes['Scene'];
scenePane.textContent = '';

let renderActorsList = () => { };
let syncGmOnlySections = () => { };
function syncAllUI(): void {
  syncGridUI();
  syncFogUI();
  syncLosUI();
  syncGmOnlySections();
  combatCtrl?.syncUI();
  lightingCtrl?.syncUI();
  automationsCtrl?.syncUI();
  objectsCtrl?.syncUI();
  objectBar?.sync(false);
  refreshAllOpenCharacterSheets();
  renderActorsList();
}

const refreshScenes = setupScenesAccordion(scenePane, {
  syncAllUI,
  onSceneRenamed: () => {
    void refreshSavedMaps?.();
  },
});
const refreshChat = setupChatTab(menuWin.tabPanes['Chat'], (archive) => {
  void codexCtrl.onArchiveCreated(archive.ruleId, archive.nodePath);
});
let refreshActorsCharacters: (() => Promise<void>) | undefined;
async function addCharacterToMap(
  char: Pf1eCharacter,
  worldPos?: { x: number; y: number }
): Promise<void> {
  let tokenLabel = char.name;
  if (char.category === 'mob') {
    const base = char.name.trim();
    let maxNum = 0;
    for (const t of tokens) {
      if (t.label === base) maxNum = Math.max(maxNum, 1);
      const m = t.label.match(
        new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(\\d+)$`)
      );
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    tokenLabel = `${base} ${maxNum + 1}`;
  }

  const cx = worldPos
    ? worldPos.x
    : (window.innerWidth / 2 - camera.x) / camera.zoom;
  const cy = worldPos
    ? worldPos.y
    : (window.innerHeight / 2 - camera.y) / camera.zoom;
  const isEvenFootprint =
    char.size === 'Large' ||
    char.size === 'Gargantuan' ||
    char.size === 'Colossal';
  const halfOffset = isEvenFootprint ? 0 : grid.size / 2;
  const snappedX =
    Math.floor((cx - grid.offsetX) / grid.size) * grid.size +
    grid.offsetX +
    halfOffset;
  const snappedY =
    Math.floor((cy - grid.offsetY) / grid.size) * grid.size +
    grid.offsetY +
    halfOffset;
  const tokenRadius = Math.round(getTokenRadiusForPf1eSize(char.size));

  sendSyncAction({
    action: 'token:add',
    x: snappedX,
    y: snappedY,
    color: char.tokenColor || '#22c55e',
    label: tokenLabel,
    size: tokenRadius,
    characterId: char.id,
    ...(char.avatarUrl ? { avatarUrl: char.avatarUrl } : {}),
    ...(char.avatarX !== undefined ? { avatarX: char.avatarX } : {}),
    ...(char.avatarY !== undefined ? { avatarY: char.avatarY } : {}),
    ...(char.avatarZoom !== undefined ? { avatarZoom: char.avatarZoom } : {}),
  });
}

async function refreshCharacterCache(): Promise<void> {
  if (!runtime.currentUser) return;
  try {
    const { characters } = await api.listCharacters();
    characterCacheById.clear();
    for (const c of characters) {
      characterCacheById.set(c.id, c);
    }
    runtime.charactersLoaded = true;
    invalidateLosCache();
    refreshAllOpenCharacterSheets();
    draw();
  } catch {
    runtime.charactersLoaded = true;
  }
}

const actorsCtrl = setupActorsTab(menuWin.tabPanes['Actors'], {
  onOpenSheet: (char) => {
    openCharacterSheet(char, characterSheetCallbacks);
  },
  onAddCharacterToMap: (char) => addCharacterToMap(char),
  onPickBestiary: (category) => {
    openBestiaryPicker({
      category,
      onCreated: async (char, placeOnMap) => {
        await refreshActorsCharacters?.();
        if (placeOnMap) {
          await addCharacterToMap(char);
        }
      },
      onOpenSheet: (char) => {
        openCharacterSheet(char, characterSheetCallbacks);
      },
    });
  },
});
renderActorsList = actorsCtrl.renderTokens;
refreshActorsCharacters = async () => {
  await actorsCtrl.refreshCharacters();
  await refreshCharacterCache();
};

let refreshConfig = async () => { };

function cleanupTransientCampaignUi(): void {
  document.body.classList.remove('vtt-no-ui');
  closeAllCharacterSheets();
  handoutsCtrl.closeAllLaunchedHandouts();
  pruneUnusedMapObjectMedia([]);
  // Remove any remaining transient wizards/popovers
  document
    .querySelectorAll<HTMLElement>('.char-wizard-win, .token-control-popover')
    .forEach((el) => el.remove());
}

async function returnToLobby(): Promise<void> {
  saveActiveSceneCamera();
  await flushDirtyBlobsNow();
  cleanupTransientCampaignUi();
  disconnectRealtimeSync();
  clearMapMedia();
  clearMapCache();
  campaignUsers.length = 0;
  runtime.activeSceneId = null;
  await api.leaveCampaign().catch(() => { });
  if (runtime.currentUser) {
    runtime.currentUser.campaignId = null;
    await lobbyView.show(runtime.currentUser);
  } else {
    loginView.show();
  }
}

async function signOutToLogin(): Promise<void> {
  saveActiveSceneCamera();
  await flushDirtyBlobsNow();
  cleanupTransientCampaignUi();
  runtime.currentUser = null;
  disconnectRealtimeSync();
  clearMapMedia();
  clearMapCache();
  campaignUsers.length = 0;
  runtime.activeSceneId = null;
  await api.logout().catch(() => { });
  lobbyView.hide();
  loginView.show();
}

refreshConfig = setupConfigTab(
  menuWin.tabPanes['Config'],
  () => draw(),
  returnToLobby,
  signOutToLogin
);

let refreshSavedMaps: (() => Promise<void>) | undefined;

const mapAccordion = createAccordionSection(scenePane, 'Load Map', true);
mapAccordion.body.innerHTML = `
  <div class="panel-row" style="gap:6px;margin-bottom:6px;">
    <button id="load-map-btn" class="mini-btn" style="flex:1;" type="button">Load Map</button>
    <button id="upload-local-map-btn" class="mini-btn" style="flex:1;" type="button">Upload Local</button>
  </div>
  <div id="saved-maps-drawer" style="display:none;flex-direction:column;gap:6px;margin-bottom:6px;">
    <div id="saved-map-preview" style="display:none;border:1px solid var(--border-default);border-radius:6px;overflow:hidden;background:#0f172a;max-height:140px;align-items:center;justify-content:center;"></div>
    <div id="saved-maps-list" class="vtt-list" style="max-height:150px;overflow-y:auto;"></div>
  </div>
  <div class="panel-row" style="gap:6px;">
    <input id="map-url-input" class="vtt-input" type="url" placeholder="Paste map URL..." style="flex:1;min-width:0;" />
    <button id="map-url-load-btn" class="mini-btn" type="button">Load</button>
  </div>
  <div id="map-load-status" style="font-size:11px;color:var(--text-muted);margin-top:4px;"></div>
`;

const loadMapBtn = requireEl<HTMLButtonElement>('load-map-btn');
const uploadLocalMapBtn = requireEl<HTMLButtonElement>('upload-local-map-btn');
const savedMapsDrawer = requireEl<HTMLElement>('saved-maps-drawer');
const savedMapPreview = requireEl<HTMLElement>('saved-map-preview');
const savedMapsList = requireEl<HTMLElement>('saved-maps-list');
const mapUrlInput = requireEl<HTMLInputElement>('map-url-input');
const mapUrlLoadBtn = requireEl<HTMLButtonElement>('map-url-load-btn');
const mapLoadStatus = requireEl<HTMLElement>('map-load-status');

function showSavedMapPreview(id: number, mime: string): void {
  savedMapPreview.textContent = '';
  savedMapPreview.style.display = 'flex';
  const src = `/api/maps/${id}`;
  if (mime.startsWith('video/')) {
    const vid = document.createElement('video');
    vid.src = src;
    vid.muted = true;
    vid.loop = true;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.style.maxWidth = '100%';
    vid.style.maxHeight = '140px';
    vid.style.objectFit = 'contain';
    savedMapPreview.appendChild(vid);
  } else {
    const img = document.createElement('img');
    img.src = src;
    img.style.maxWidth = '100%';
    img.style.maxHeight = '140px';
    img.style.objectFit = 'contain';
    savedMapPreview.appendChild(img);
  }
}

async function applyMapBlobToActiveScene(blob: Blob): Promise<void> {
  const dims = await loadMapMediaFromBlob(blob);
  initFogCanvas(dims.width, dims.height, true);
  initPaintCanvas(dims.width, dims.height, true);
  forceFogRevealResync();
  runtime.fogDirty = true;
  resetView();
  autoAlignGrid();
  scheduleSave();
}

refreshSavedMaps = async () => {
  if (!runtime.currentUser) return;
  try {
    const { maps } = await api.listMaps();
    savedMapsList.textContent = '';
    if (maps.length === 0) {
      savedMapsList.textContent = 'No saved maps yet.';
      savedMapPreview.style.display = 'none';
      return;
    }
    for (const m of maps) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';
      row.addEventListener('pointerenter', () => showSavedMapPreview(m.id, m.mime));

      const label = document.createElement('span');
      label.textContent = m.name;
      label.style.flex = '1';
      label.style.minWidth = '0';
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      label.style.whiteSpace = 'nowrap';

      const actions = document.createElement('div');
      actions.className = 'panel-row';
      actions.style.gap = '4px';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'vtt-input';
        input.style.flex = '1';
        input.style.minWidth = '0';
        input.style.padding = '3px 6px';
        input.value = m.name;

        let committed = false;
        const commit = async () => {
          if (committed) return;
          committed = true;
          const nextName = input.value.trim();
          if (nextName && nextName !== m.name) {
            await api.renameSavedMap(m.id, nextName).catch(() => {});
            await refreshScenes();
          }
          await refreshSavedMaps?.();
        };

        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            void commit();
          } else if (ev.key === 'Escape') {
            committed = true;
            void refreshSavedMaps?.();
          }
        });
        input.addEventListener('blur', () => {
          void commit();
        });

        row.replaceChild(input, label);
        input.focus();
        input.select();
      });

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'mini-btn';
      useBtn.textContent = 'Use';
      useBtn.addEventListener('click', async () => {
        mapLoadStatus.textContent = `Loading ${m.name}...`;
        try {
          saveActiveSceneCamera();
          await flushDirtyBlobsNow();
          const [blob, { scene }] = await Promise.all([
            api.fetchSavedMapBlob(m.id),
            api.createScene(m.name),
          ]);
          await api.applySavedMapToScene(scene.id, m.id);
          await applySceneData(scene, syncAllUI);
          await applyMapBlobToActiveScene(blob);
          mapLoadStatus.textContent = `Loaded ${m.name}`;
          await refreshScenes();
        } catch (err) {
          mapLoadStatus.textContent =
            err instanceof Error ? err.message : 'Failed to load map';
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', async () => {
        await api.deleteSavedMap(m.id).catch(() => {});
        await refreshSavedMaps?.();
      });

      actions.append(editBtn, useBtn, delBtn);
      row.append(label, actions);
      savedMapsList.appendChild(row);
    }
  } catch {
    savedMapsList.textContent = 'Could not load saved maps.';
  }
};

loadMapBtn.addEventListener('click', () => {
  const opening = savedMapsDrawer.style.display === 'none';
  savedMapsDrawer.style.display = opening ? 'flex' : 'none';
  loadMapBtn.classList.toggle('active', opening);
  if (opening) {
    void refreshSavedMaps?.();
  }
});

uploadLocalMapBtn.addEventListener('click', () => mapInput.click());

async function loadMapFromUrl(): Promise<void> {
  const url = mapUrlInput.value.trim();
  if (!url) return;
  mapLoadStatus.textContent = 'Importing from URL...';
  try {
    saveActiveSceneCamera();
    await flushDirtyBlobsNow();
    const { map } = await api.importMapFromUrl(url);
    const [blob, { scene }] = await Promise.all([
      api.fetchSavedMapBlob(map.id),
      api.createScene(map.name),
    ]);
    await api.applySavedMapToScene(scene.id, map.id);
    await applySceneData(scene, syncAllUI);
    await applyMapBlobToActiveScene(blob);
    mapUrlInput.value = '';
    mapLoadStatus.textContent = `Loaded ${map.name}`;
    await Promise.all([
      refreshScenes(),
      savedMapsDrawer.style.display !== 'none'
        ? refreshSavedMaps?.()
        : Promise.resolve(),
    ]);
  } catch (err) {
    mapLoadStatus.textContent =
      err instanceof Error ? err.message : 'URL import failed';
  }
}

mapUrlLoadBtn.addEventListener('click', () => void loadMapFromUrl());
mapUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void loadMapFromUrl();
  }
});

const gridAccordion = createAccordionSection(scenePane, 'Grid', true);
gridAccordion.body.innerHTML = `
  <div class="panel-row">
    <span class="panel-label">Square Size</span>
    <span id="grid-size-val">64 px</span>
  </div>
  <input id="grid-size-slider" type="range" min="16" max="256" step="0.05" value="64" />
  <div class="panel-row" style="gap:6px;">
    <button id="grid-size-minus" class="mini-btn" type="button">-1 px</button>
    <button id="grid-size-plus" class="mini-btn" type="button">+1 px</button>
    <button id="grid-size-round" class="mini-btn" type="button" title="Round square size to nearest whole pixel">Round</button>
    <button id="grid-toggle-btn" class="mini-btn" type="button">Hide Grid</button>
  </div>
  <div class="panel-row">
    <span class="panel-label">Grid Color</span>
    <button id="grid-color-btn" class="paint-swatch" type="button" title="Choose grid color" style="width:26px;height:26px;flex-shrink:0;"></button>
  </div>
  <div id="grid-color-palette" class="paint-colors-box" style="display:none;margin-bottom:4px;">
    <div id="grid-color-grid" class="paint-palette-grid"></div>
  </div>
  <div class="panel-row">
    <span class="panel-label">Grid Opacity</span>
    <span id="grid-opacity-val">25%</span>
  </div>
  <input id="grid-opacity-slider" class="paint-slider" type="range" min="0" max="1" step="0.05" value="0.25" />
  <div class="panel-row">
    <span class="panel-label">Align Offset</span>
    <span id="grid-offset-val">0, 0</span>
  </div>
  <div class="nudge-grid">
    <span></span>
    <button id="nudge-up" class="mini-btn" type="button">↑</button>
    <span></span>
    <button id="nudge-left" class="mini-btn" type="button">←</button>
    <button id="nudge-reset" class="mini-btn" type="button">0</button>
    <button id="nudge-right" class="mini-btn" type="button">→</button>
    <span></span>
    <button id="nudge-down" class="mini-btn" type="button">↓</button>
    <span></span>
  </div>
  <button id="auto-align-btn" class="mini-btn" type="button">Auto-Align to Map</button>
  <div id="grid-detect-status"></div>
`;

gridSizeSlider = requireEl<HTMLInputElement>('grid-size-slider');
gridSizeVal = requireEl<HTMLElement>('grid-size-val');
gridSizeMinus = requireEl<HTMLButtonElement>('grid-size-minus');
gridSizePlus = requireEl<HTMLButtonElement>('grid-size-plus');
gridSizeRound = requireEl<HTMLButtonElement>('grid-size-round');
gridToggleBtn = requireEl<HTMLButtonElement>('grid-toggle-btn');
gridOffsetVal = requireEl<HTMLElement>('grid-offset-val');
autoAlignBtn = requireEl<HTMLButtonElement>('auto-align-btn');
gridDetectStatus = requireEl<HTMLElement>('grid-detect-status');
gridColorBtn = requireEl<HTMLButtonElement>('grid-color-btn');
const gridColorPalette = requireEl<HTMLElement>('grid-color-palette');
const gridColorGrid = requireEl<HTMLElement>('grid-color-grid');
gridColorSwatches = new Map<string, HTMLButtonElement>();

for (const hex of PAINT_PALETTE) {
  const sw = document.createElement('button');
  sw.type = 'button';
  sw.className = 'paint-swatch';
  sw.style.background = hex;
  sw.addEventListener('click', () => {
    grid.color = hex;
    gridColorPalette.style.display = 'none';
    syncGridUI();
    draw();
    sendSyncAction({ action: 'grid:update', grid: { ...grid } });
  });
  gridColorSwatches.set(hex.toLowerCase(), sw);
  gridColorGrid.appendChild(sw);
}

gridColorBtn.addEventListener('click', () => {
  gridColorPalette.style.display =
    gridColorPalette.style.display === 'none' ? 'flex' : 'none';
});

gridOpacitySlider = requireEl<HTMLInputElement>('grid-opacity-slider');
gridOpacityVal = requireEl<HTMLElement>('grid-opacity-val');
gridOpacitySlider.addEventListener('input', () => {
  grid.opacity = Number(gridOpacitySlider!.value);
  syncGridUI();
  draw();
  sendSyncAction({ action: 'grid:update', grid: { ...grid } });
});

gridSizeSlider.addEventListener('input', (e: Event) =>
  setGridSize(Number((e.target as HTMLInputElement).value))
);
gridSizeMinus.addEventListener('click', () => setGridSize(grid.size - 1));
gridSizePlus.addEventListener('click', () => setGridSize(grid.size + 1));
gridSizeRound.addEventListener('click', () =>
  setGridSize(Math.round(grid.size))
);

gridToggleBtn.addEventListener('click', () => {
  grid.visible = !grid.visible;
  syncGridUI();
  draw();
  sendSyncAction({ action: 'grid:update', grid: { ...grid } });
});

requireEl<HTMLButtonElement>('nudge-up').addEventListener('click', () =>
  nudgeGrid(0, -2)
);
requireEl<HTMLButtonElement>('nudge-down').addEventListener('click', () =>
  nudgeGrid(0, 2)
);
requireEl<HTMLButtonElement>('nudge-left').addEventListener('click', () =>
  nudgeGrid(-2, 0)
);
requireEl<HTMLButtonElement>('nudge-right').addEventListener('click', () =>
  nudgeGrid(2, 0)
);
requireEl<HTMLButtonElement>('nudge-reset').addEventListener('click', () => {
  grid.offsetX = 0;
  grid.offsetY = 0;
  syncGridUI();
  draw();
  sendSyncAction({ action: 'grid:update', grid: { ...grid } });
});
autoAlignBtn.addEventListener('click', autoAlignGrid);

syncGridUI();

const interactAccordion = createAccordionSection(
  toolsWin.body,
  'Interact',
  true,
  'tools-interact',
  { enabled: true, w: 300, h: 'auto' }
);
interactAccordion.body.innerHTML = `
  <div class="panel-row" style="margin-bottom:4px;">
    <button id="tools-select-btn" class="mini-btn" type="button" style="flex:1">Select</button>
    <button id="tools-delete-btn" class="mini-btn" type="button" style="flex:1">Delete</button>
    <button id="tools-pan-btn" class="mini-btn" type="button" style="flex:1">Pan</button>
    <button id="tools-ruler-btn" class="mini-btn" type="button" style="flex:1">Ruler</button>
  </div>
  <div class="panel-row" style="margin-bottom:4px;">
    <button id="tools-cone-btn" class="mini-btn" type="button" style="flex:1" title="PF1e 90° Cone template (click & drag to aim; Shift for free angle)">Cone</button>
    <button id="tools-radius-btn" class="mini-btn" type="button" style="flex:1" title="PF1e Radius template (click grid intersection to place)">Radius</button>
    <button id="tools-line-btn" class="mini-btn" type="button" style="flex:1" title="PF1e 5-ft Line template (click & drag to aim; Shift to snap 45°)">Line</button>
    <button id="tools-cube-btn" class="mini-btn" type="button" style="flex:1" title="PF1e Square / Cube template (e.g. Grease 10 ft)">Cube</button>
  </div>
  <div class="panel-row" style="margin-bottom:4px;">
    <button id="tools-ping-btn" class="mini-btn" type="button" style="flex:1" title="Ping a spot on the map for all players (or Alt+Click anytime)">Ping</button>
    <button id="tools-clear-aoe-btn" class="mini-btn" type="button" style="flex:1" title="Clear all spell templates (GM clears all; players clear their own)">Clear AoE</button>
  </div>
  <div class="panel-row" style="margin-bottom:2px;">
    <span class="panel-label">Size</span>
    <span id="tools-aoe-size-val" style="font-size:11px;color:var(--text-muted);">${runtime.aoeSizeFt} ft</span>
  </div>
  <input id="tools-aoe-size-slider" class="paint-slider" type="range" min="5" max="120" step="5" value="${runtime.aoeSizeFt}" />
`;

toolsSelectBtn = requireEl<HTMLButtonElement>('tools-select-btn');
const toolsDeleteBtn = requireEl<HTMLButtonElement>('tools-delete-btn');
toolsPanBtn = requireEl<HTMLButtonElement>('tools-pan-btn');
toolsRulerBtn = requireEl<HTMLButtonElement>('tools-ruler-btn');
toolsConeBtn = requireEl<HTMLButtonElement>('tools-cone-btn');
toolsRadiusBtn = requireEl<HTMLButtonElement>('tools-radius-btn');
toolsLineBtn = requireEl<HTMLButtonElement>('tools-line-btn');
toolsCubeBtn = requireEl<HTMLButtonElement>('tools-cube-btn');
toolsPingBtn = requireEl<HTMLButtonElement>('tools-ping-btn');
const toolsClearAoeBtn = requireEl<HTMLButtonElement>('tools-clear-aoe-btn');
toolsAoeSizeSlider = requireEl<HTMLInputElement>('tools-aoe-size-slider');
toolsAoeSizeVal = requireEl<HTMLSpanElement>('tools-aoe-size-val');

toolsSelectBtn.addEventListener('click', () => setActiveTool('select'));
toolsDeleteBtn.addEventListener('click', () => {
  deleteSelectedItem();
});
toolsPanBtn.addEventListener('click', () => setActiveTool('pan'));
toolsRulerBtn.addEventListener('click', () => setActiveTool('ruler'));
toolsConeBtn.addEventListener('click', () => setActiveTool('aoe-cone'));
toolsRadiusBtn.addEventListener('click', () => setActiveTool('aoe-radius'));
toolsLineBtn.addEventListener('click', () => setActiveTool('aoe-line'));
toolsCubeBtn.addEventListener('click', () => setActiveTool('aoe-cube'));
toolsPingBtn.addEventListener('click', () => setActiveTool('ping'));
toolsClearAoeBtn.addEventListener('click', () => {
  const isGm = runtime.currentUser?.role === 'gm';
  const myId = runtime.currentUser?.id ?? null;
  let removed = false;
  for (let i = spellTemplates.length - 1; i >= 0; i--) {
    const t = spellTemplates[i];
    if (isGm || t.ownerId === null || t.ownerId === myId) {
      if (runtime.selectedTemplateId === t.id) runtime.selectedTemplateId = null;
      spellTemplates.splice(i, 1);
      removed = true;
    }
  }
  if (removed) {
    syncTemplatesToServer();
    objectBar?.sync(false);
    draw();
  }
});
toolsAoeSizeSlider.addEventListener('input', () => {
  const nextFt = Math.max(5, Math.min(120, Number(toolsAoeSizeSlider?.value) || 20));
  runtime.aoeSizeFt = nextFt;
  if (toolsAoeSizeVal) toolsAoeSizeVal.textContent = `${nextFt} ft`;
  if (runtime.pendingTemplateDraft) {
    runtime.pendingTemplateDraft.sizeFt = nextFt;
  }
  if (runtime.selectedTemplateId !== null) {
    const sel = spellTemplates.find((t) => t.id === runtime.selectedTemplateId);
    if (sel) {
      sel.sizeFt = nextFt;
      syncTemplatesToServer();
    }
  }
  draw();
});
syncToolUI();

const diceAccordion = createAccordionSection(
  toolsWin.body,
  'Dice',
  true,
  'tools-dice',
  { enabled: true, w: 280, h: 'auto' }
);
diceAccordion.body.innerHTML = `
  <div class="dice-controls-row">
    <div class="dice-field">
      <span class="panel-label">Quantity</span>
      <div class="dice-stepper-pill">
        <button id="dice-qty-down" class="dice-circle-btn" type="button">−</button>
        <input id="dice-qty-input" class="dice-num-input" type="number" min="1" max="100" value="1" />
        <button id="dice-qty-up" class="dice-circle-btn" type="button">+</button>
      </div>
    </div>
    <div class="dice-field">
      <span class="panel-label">Modifier</span>
      <div class="dice-stepper-pill">
        <button id="dice-mod-down" class="dice-circle-btn" type="button">−</button>
        <input id="dice-mod-input" class="dice-num-input" type="number" min="-999" max="999" value="0" />
        <button id="dice-mod-up" class="dice-circle-btn" type="button">+</button>
      </div>
    </div>
  </div>
  <div class="dice-grid">
    <button class="mini-btn dice-btn" type="button" data-die="2">d2</button>
    <button class="mini-btn dice-btn" type="button" data-die="4">d4</button>
    <button class="mini-btn dice-btn" type="button" data-die="6">d6</button>
    <button class="mini-btn dice-btn" type="button" data-die="8">d8</button>
    <button class="mini-btn dice-btn" type="button" data-die="10">d10</button>
    <button class="mini-btn dice-btn" type="button" data-die="12">d12</button>
    <button class="mini-btn dice-btn" type="button" data-die="20">d20</button>
    <button class="mini-btn dice-btn" type="button" data-die="100">d100</button>
  </div>
`;

const diceQtyInput = requireEl<HTMLInputElement>('dice-qty-input');
const diceModInput = requireEl<HTMLInputElement>('dice-mod-input');

requireEl<HTMLButtonElement>('dice-qty-down').addEventListener('click', () => {
  const cur = Math.max(1, Number(diceQtyInput.value) || 1);
  diceQtyInput.value = String(Math.max(1, cur - 1));
});
requireEl<HTMLButtonElement>('dice-qty-up').addEventListener('click', () => {
  const cur = Math.max(1, Number(diceQtyInput.value) || 1);
  diceQtyInput.value = String(Math.min(100, cur + 1));
});
requireEl<HTMLButtonElement>('dice-mod-down').addEventListener('click', () => {
  const cur = Number(diceModInput.value) || 0;
  diceModInput.value = String(cur - 1);
});
requireEl<HTMLButtonElement>('dice-mod-up').addEventListener('click', () => {
  const cur = Number(diceModInput.value) || 0;
  diceModInput.value = String(cur + 1);
});

diceAccordion.body
  .querySelectorAll<HTMLButtonElement>('.dice-btn')
  .forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sides = Number(btn.dataset.die);
      const qty = Math.min(100, Math.max(1, Math.floor(Number(diceQtyInput.value) || 1)));
      const mod = Math.trunc(Number(diceModInput.value) || 0);
      diceQtyInput.value = String(qty);
      diceModInput.value = String(mod);

      const modPart = mod === 0 ? '' : mod > 0 ? ` + ${mod}` : ` - ${Math.abs(mod)}`;
      const cmd = `/roll ${qty}d${sides}${modPart}`;
      try {
        await api.sendChat(cmd);
        await refreshChat();
      } catch (err) {
        console.warn('Dice roll failed:', err);
      }
    });
  });

const paintAccordion = createAccordionSection(
  toolsWin.body,
  'Paint',
  false,
  'tools-paint',
  { enabled: true, w: 320, h: 'auto' }
);
paintCtrl = populatePaintPanel(paintAccordion.body, () =>
  setActiveTool('paint')
);

const combatAccordion = createAccordionSection(
  toolsWin.body,
  'Combat',
  false,
  'tools-combat',
  { enabled: true, w: 300, h: 'auto' }
);
combatCtrl = populateCombatPanel(combatAccordion.body, {
  onAnnounce: async (text) => {
    await api.sendChat(text).catch(() => {});
    await refreshChat();
  },
  onTurnTokenSelected: () => {
    objectBar?.sync(true);
    renderActorsList();
  },
});

const lightingAccordion = createAccordionSection(
  toolsWin.body,
  'Lighting',
  false,
  'tools-lighting',
  { enabled: true, w: 300, h: 'auto' }
);
lightingCtrl = populateLightingPanel(
  lightingAccordion.body,
  () => setActiveTool('place-light'),
  () => setActiveTool('draw-ambient-zone')
);

const losAccordion = createAccordionSection(
  toolsWin.body,
  'Line of Sight',
  true,
  'tools-los',
  { enabled: true, w: 280, h: 'auto' }
);
losAccordion.body.innerHTML = `
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 6px;align-items:center;">
    <span class="panel-label" style="text-align:center;">LoS</span>
    <span class="panel-label" style="text-align:center;">GM Peek</span>
    <button id="los-enable-btn" class="mini-btn" style="width:100%;" type="button">Off</button>
    <button id="los-peek-btn" class="mini-btn" style="width:100%;" type="button">Off</button>
  </div>
  <hr class="paint-divider" style="margin:6px 0;" />
  <div class="panel-row" style="margin-bottom:4px;">
    <span class="panel-label" style="font-size:11px;">Wall Lines</span>
    <button id="los-wall-snap-btn" class="mini-btn mini-btn-xs" type="button" title="Toggle snapping to other walls">Snap Walls: On</button>
  </div>
  <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-bottom:4px;">
    <button id="los-wall-line" class="mini-btn" type="button" title="Single wall line (Shift: 45° snap)">Line</button>
    <button id="los-wall-chain" class="mini-btn" type="button" title="Connected polyline walls (Right-click, Esc, or double-click to finish)">Chain</button>
    <button id="los-wall-rect" class="mini-btn" type="button" title="Rectangular room walls (Shift: Square)">Rect</button>
    <button id="los-wall-ellipse" class="mini-btn" type="button" title="Curved oval/circle walls (Shift: Circle)">Oval</button>
  </div>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-bottom:4px;">
    <button id="los-tool-door" class="mini-btn" type="button" title="Door (separate object; cuts into wall)">Door</button>
    <button id="los-tool-secret" class="mini-btn" type="button" title="Secret door (separate object)">Secret</button>
    <button id="los-tool-erase" class="mini-btn" type="button" title="Erase wall or door segment">Erase</button>
  </div>
  <button id="los-clear-all" class="mini-btn" style="width:100%;" type="button">Clear Walls</button>
`;

losEnableBtn = requireEl<HTMLButtonElement>('los-enable-btn');
losPeekBtn = requireEl<HTMLButtonElement>('los-peek-btn');
losWallLineBtn = requireEl<HTMLButtonElement>('los-wall-line');
losWallChainBtn = requireEl<HTMLButtonElement>('los-wall-chain');
losWallRectBtn = requireEl<HTMLButtonElement>('los-wall-rect');
losWallEllipseBtn = requireEl<HTMLButtonElement>('los-wall-ellipse');
losWallSnapBtn = requireEl<HTMLButtonElement>('los-wall-snap-btn');
losToolDoor = requireEl<HTMLButtonElement>('los-tool-door');
losToolSecretDoor = requireEl<HTMLButtonElement>('los-tool-secret');
losToolErase = requireEl<HTMLButtonElement>('los-tool-erase');

losEnableBtn.addEventListener('click', () => {
  los.enabled = !los.enabled;
  invalidateLosCache();
  syncLosUI();
  draw();
  sendSyncAction({
    action: 'los:update',
    los: { enabled: los.enabled, peek: los.peek, wallSnap: los.wallSnap !== false },
  });
});

losPeekBtn.addEventListener('click', () => {
  if (runtime.currentUser?.role !== 'gm') return;
  los.peek = !los.peek;
  syncLosUI();
  draw();
  sendSyncAction({
    action: 'los:update',
    los: { enabled: los.enabled, peek: los.peek, wallSnap: los.wallSnap !== false },
  });
});

losWallSnapBtn.addEventListener('click', () => {
  los.wallSnap = !(los.wallSnap !== false);
  if (!los.wallSnap) {
    runtime.wallSnapPreview = null;
  }
  saveWallPrefs();
  syncLosUI();
  draw();
  sendSyncAction({
    action: 'los:update',
    los: { enabled: los.enabled, peek: los.peek, wallSnap: los.wallSnap },
  });
});

losWallLineBtn.addEventListener('click', () => setWallDrawTool('line'));
losWallChainBtn.addEventListener('click', () => setWallDrawTool('chain'));
losWallRectBtn.addEventListener('click', () => setWallDrawTool('rect'));
losWallEllipseBtn.addEventListener('click', () => setWallDrawTool('ellipse'));
losToolDoor.addEventListener('click', () => setActiveTool('los-door'));
losToolSecretDoor.addEventListener('click', () =>
  setActiveTool('los-secret-door')
);
losToolErase.addEventListener('click', () => setActiveTool('los-erase'));

requireEl<HTMLButtonElement>('los-clear-all').addEventListener('click', () => {
  walls.length = 0;
  runtime.selectedWallId = null;
  runtime.wallChain = null;
  runtime.draftWall = null;
  runtime.wallSnapPreview = null;
  objectBar?.sync(false);
  invalidateLosCache();
  draw();
  sendSyncAction({ action: 'wall:clear' });
});

syncLosUI();

const fogAccordion = createAccordionSection(
  toolsWin.body,
  'Fog of War',
  true,
  'tools-fog',
  { enabled: true, w: 280, h: 'auto' }
);
fogAccordion.body.innerHTML = `
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 6px;align-items:center;">
    <span class="panel-label" style="text-align:center;">Fog</span>
    <span class="panel-label" style="text-align:center;">GM Peek</span>
    <button id="fog-enable-btn" class="mini-btn" style="width:100%;" type="button">Off</button>
    <button id="fog-peek-btn" class="mini-btn" style="width:100%;" type="button">Off</button>
  </div>
  <hr class="paint-divider" style="margin:6px 0;" />
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
    <button id="fog-tool-reveal" class="mini-btn" type="button">Reveal</button>
    <button id="fog-tool-hide" class="mini-btn" type="button">Hide</button>
    <button id="fog-cover-all" class="mini-btn" type="button">Cover All</button>
    <button id="fog-reveal-all" class="mini-btn" type="button">Reveal All</button>
  </div>
  <div class="paint-slider-col" style="margin-top:6px;">
    <div class="panel-row">
      <span class="panel-label">Brush</span>
      <span id="fog-brush-val">100 px</span>
    </div>
    <input id="fog-brush-slider" class="paint-slider" type="range" min="24" max="300" value="100" />
  </div>
`;

fogEnableBtn = requireEl<HTMLButtonElement>('fog-enable-btn');
fogPeekBtn = requireEl<HTMLButtonElement>('fog-peek-btn');
fogToolReveal = requireEl<HTMLButtonElement>('fog-tool-reveal');
fogToolHide = requireEl<HTMLButtonElement>('fog-tool-hide');
fogBrushSlider = requireEl<HTMLInputElement>('fog-brush-slider');
fogBrushVal = requireEl<HTMLElement>('fog-brush-val');

fogEnableBtn.addEventListener('click', () => {
  fog.enabled = !fog.enabled;
  if (!fog.enabled && runtime.activeTool === 'fog') {
    runtime.activeTool = 'select';
  }
  syncFogUI();
  draw();
  sendSyncAction({
    action: 'fog:update',
    fog: { enabled: fog.enabled, peek: fog.peek, brushSize: fog.brushSize },
  });
});

fogPeekBtn.addEventListener('click', () => {
  if (runtime.currentUser?.role !== 'gm') return;
  fog.peek = !fog.peek;
  syncFogUI();
  draw();
  sendSyncAction({
    action: 'fog:update',
    fog: { enabled: fog.enabled, peek: fog.peek, brushSize: fog.brushSize },
  });
});

fogToolReveal.addEventListener('click', () => setFogBrush('reveal'));
fogToolHide.addEventListener('click', () => setFogBrush('hide'));

fogBrushSlider.addEventListener('input', (e: Event) => {
  fog.brushSize = Number((e.target as HTMLInputElement).value);
  syncFogUI();
  sendSyncAction({
    action: 'fog:update',
    fog: { enabled: fog.enabled, peek: fog.peek, brushSize: fog.brushSize },
  });
});

requireEl<HTMLButtonElement>('fog-cover-all').addEventListener('click', () => {
  fogCtx.globalCompositeOperation = 'source-over';
  fogCtx.fillStyle = '#030407';
  fogCtx.fillRect(0, 0, fogCanvas.width, fogCanvas.height);
  forceFogRevealResync();
  runtime.fogDirty = true;
  draw();
  scheduleSave();
});

requireEl<HTMLButtonElement>('fog-reveal-all').addEventListener('click', () => {
  fogCtx.clearRect(0, 0, fogCanvas.width, fogCanvas.height);
  forceFogRevealResync();
  runtime.fogDirty = true;
  draw();
  scheduleSave();
});

syncFogUI();

const objectsAccordion = createAccordionSection(
  toolsWin.body,
  'Objects',
  false,
  'tools-objects',
  { enabled: true, w: 320, h: 'auto' }
);
objectsCtrl = populateObjectsPanel(objectsAccordion.body, {
  onStartPlaceObject: () => setActiveTool('place-object'),
  onSelectionChanged: () => objectBar?.sync(true),
});

const automationsAccordion = createAccordionSection(
  toolsWin.body,
  'Automations',
  false,
  'tools-automations',
  { enabled: true, w: 320, h: 'auto' }
);
automationsCtrl = populateAutomationsPanel(automationsAccordion.body, {
  onStartPlaceAutomation: () => setActiveTool('place-automation'),
  onSelectionChanged: () => objectBar?.sync(true),
});

syncMenuToggle = bindWindowToggle(vttMenuBtn, menuWin);
syncToolsToggle = bindWindowToggle(vttToolsBtn, toolsWin);

const characterSheetCallbacks = {
  onRoll: async (label: string, expr: string) => {
    const res = await api.sendChat(`/roll ${expr}`, label).catch(() => null);
    if (res?.message) {
      combatCtrl?.handleChatMessage(res.message);
    }
    await refreshChat();
  },
  onPostText: async (text: string) => {
    await api.sendChat(text).catch(() => {});
    await refreshChat();
  },
  onInspectRule: (ruleId: number) => {
    void codexCtrl.openRule(ruleId).then(() => syncCodexToggle());
  },
  onSearchCodex: async (
    query: string,
    opts?: { categories?: string[]; fallbackQuery?: string }
  ) => {
    const candidates = buildCodexSearchQueries(query, opts?.fallbackQuery);
    const prefCats = opts?.categories ?? [];
    for (const q of candidates) {
      // First try preferred categories for highest relevance
      for (const cat of prefCats) {
        try {
          const { rules } = await api.searchPf1eRules({ q, category: cat, limit: 10 });
          if (rules.length > 0) {
            const best =
              rules.find((r) => r.title.toLowerCase() === q.toLowerCase()) ??
              rules.find((r) => r.title.toLowerCase().startsWith(q.toLowerCase())) ??
              rules[0];
            await codexCtrl.openRule(best.id);
            syncCodexToggle();
            return best.id;
          }
        } catch {
          // try next
        }
      }
      // Fallback: search across all Codex categories
      try {
        const { rules } = await api.searchPf1eRules({ q, limit: 10 });
        if (rules.length > 0) {
          const best =
            rules.find((r) => r.title.toLowerCase() === q.toLowerCase()) ??
            rules.find((r) => r.title.toLowerCase().startsWith(q.toLowerCase())) ??
            rules[0];
          await codexCtrl.openRule(best.id);
          syncCodexToggle();
          return best.id;
        }
      } catch {
        // try next
      }
    }
    const fallback = candidates[0] || query.trim();
    if (fallback) {
      await codexCtrl.openSearch(fallback);
      syncCodexToggle();
    }
    return null;
  },
  onCharacterSaved: (saved: Pf1eCharacter) => {
    characterCacheById.set(saved.id, saved);
    void refreshActorsCharacters?.();
  },
  onOpenChange: () => {
    objectBar?.sync(false);
  },
  getCharactersById: () => characterCacheById,
};

const codexCtrl = createCodexWindow({
  onPostToChat: () => refreshChat(),
  onImportBestiary: async (rule, category) => {
    await api.importBestiaryCharacter(
      rule.id,
      category,
      category === 'mob' ? runtime.activeSceneId : undefined
    );
    await refreshActorsCharacters?.();
  },
  onApplyRule: (rule) => {
    if (rule.category === 'bestiary') {
      void api
        .importBestiaryCharacter(rule.id, 'mob', runtime.activeSceneId)
        .then(({ character }) => {
          openCharacterSheet(character, characterSheetCallbacks);
          return refreshActorsCharacters?.();
        })
        .catch(() => {});
      return;
    }

    const targetId = getLastFocusedCharacterId();
    const char = targetId !== null ? getOpenCharacter(targetId) : null;
    if (!char) return;

    if (rule.category === 'races') {
      const st = rule.structured as Partial<import('./types').Pf1eRaceStructured>;
      char.race = rule.title;
      if (st?.kind === 'race') {
        if (st.size) char.size = st.size as import('./types').Pf1eSize;
        if (st.baseSpeedFt !== undefined) char.speedFt = st.baseSpeedFt;
        if (st.senses) char.senses = [...st.senses];
        if (st.languages) char.languages = st.languages;
        char.abilities.racial = {
          str: st.abilityMods?.str ?? 0,
          dex: st.abilityMods?.dex ?? 0,
          con: st.abilityMods?.con ?? 0,
          int: st.abilityMods?.int ?? 0,
          wis: st.abilityMods?.wis ?? 0,
          cha: st.abilityMods?.cha ?? 0,
        };
      }
    } else if (rule.category === 'feats') {
      char.feats.push({
        id: `feat-${Date.now()}`,
        name: rule.title,
        kind: 'feat',
        ruleId: rule.id,
        summary: rule.summary,
      });
    } else if (rule.category === 'magic') {
      char.spells.push({
        id: `sp-${Date.now()}`,
        name: rule.title,
        level: 1,
        school: '',
        prepared: 1,
        cast: 0,
        ruleId: rule.id,
        summary: rule.summary,
      });
    } else if (rule.category === 'traits') {
      char.traits.push({
        id: `trait-${Date.now()}`,
        name: rule.title,
        kind: 'trait',
        ruleId: rule.id,
        summary: rule.summary,
      });
    } else {
      char.gear.push({
        id: `gear-${Date.now()}`,
        name: rule.title,
        kind: 'gear',
        ruleId: rule.id,
        summary: rule.summary,
      });
    }

    saveAndRefreshOpenCharacter(char);
    void api.updateCharacter(char.id, char).catch(() => {});
  },
  onClose: () => syncCodexToggle(),
});
syncCodexToggle = bindWindowToggle(vttCodexBtn, codexCtrl.win);
vttCodexBtn.addEventListener('click', () => {
  if (codexCtrl.win.state.open) {
    void codexCtrl.refresh(undefined, true);
  }
});

const handoutsCtrl = createHandoutsWindow({
  onClose: () => syncHandoutsToggle(),
  onUseAsMap: async (item) => {
    mapLoadStatus.textContent = `Loading ${item.name} as Map...`;
    try {
      saveActiveSceneCamera();
      await flushDirtyBlobsNow();
      const { mapId, name } = await api.useHandoutAsMap(item.id);
      const [blob, { scene }] = await Promise.all([
        api.fetchSavedMapBlob(mapId),
        api.createScene(name),
      ]);
      await api.applySavedMapToScene(scene.id, mapId);
      await applySceneData(scene, syncAllUI);
      await applyMapBlobToActiveScene(blob);
      mapLoadStatus.textContent = `Loaded ${name}`;
      await Promise.all([refreshScenes(), refreshSavedMaps?.()]);
    } catch (err) {
      mapLoadStatus.textContent =
        err instanceof Error ? err.message : 'Failed to load asset as map';
    }
  },
  onSetTokenAvatar: (item) => {
    const src = item.linkedAvatarFile
      ? `/api/avatars/${item.linkedAvatarFile}`
      : item.fileUrl || item.externalUrl || '';
    if (!src) return;
    const targetTok =
      (runtime.selectedTokenId !== null
        ? tokens.find((t) => t.id === runtime.selectedTokenId)
        : undefined) ??
      tokens.find((t) => canControlToken(t));
    if (!targetTok) return;
    runtime.selectedTokenId = targetTok.id;
    targetTok.avatarUrl = src;
    targetTok.avatarX = undefined;
    targetTok.avatarY = undefined;
    targetTok.avatarZoom = undefined;
    openAvatarWindow(
      targetTok,
      (characterId, avatarUrl, avatarX, avatarY, avatarZoom) => {
        void api
          .updateCharacter(characterId, {
            avatarUrl,
            avatarX,
            avatarY,
            avatarZoom,
          })
          .then(({ character }) => {
            saveAndRefreshOpenCharacter(character);
          })
          .catch(() => {});
      },
      () => {
        objectBar?.sync(false);
      }
    );
    objectBar?.sync(false);
  },
  onItemsChanged: (journalItems) => {
    automationsCtrl?.setJournalItems(journalItems);
    if (savedMapsDrawer.style.display !== 'none') {
      void refreshSavedMaps?.();
    }
  },
});
syncHandoutsToggle = bindWindowToggle(vttHandoutsBtn, handoutsCtrl.win);
vttHandoutsBtn.addEventListener('click', () => {
  if (handoutsCtrl.win.state.open) {
    void handoutsCtrl.refresh();
  }
});

objectBar = createObjectBar({
  onDelete: () => {
    deleteSelectedItem();
  },
  onLightsChanged: () => {
    lightingCtrl?.syncUI();
  },
  onAutomationsChanged: () => {
    automationsCtrl?.syncUI();
  },
  onObjectsChanged: () => {
    objectsCtrl?.syncUI();
  },
  onEditAutomation: (auto) => {
    automationsCtrl?.openEditorFor(auto);
  },
  onOpenCharacterSheet: (characterId) => {
    if (isCharacterSheetOpen(characterId)) {
      closeCharacterSheet(characterId);
      objectBar?.sync(false);
      return;
    }
    const selTokId = runtime.selectedTokenId ?? undefined;
    void api
      .getCharacter(characterId)
      .then(({ character }) => {
        characterCacheById.set(character.id, character);
        openCharacterSheet(character, characterSheetCallbacks, selTokId);
      })
      .catch(() => {});
  },
  onOpenAvatar: (token) => {
    openAvatarWindow(
      token,
      (characterId, avatarUrl, avatarX, avatarY, avatarZoom) => {
        void api
          .updateCharacter(characterId, {
            avatarUrl,
            avatarX,
            avatarY,
            avatarZoom,
          })
          .then(({ character }) => {
            saveAndRefreshOpenCharacter(character);
          })
          .catch(() => {});
      },
      () => {
        objectBar?.sync(false);
      }
    );
  },
});

syncGmOnlySections = () => {
  const isGm = runtime.currentUser?.role === 'gm';
  if (!isGm) {
    runtime.simulatePlayerView = false;
    if (
      runtime.activeTool === 'place-light' ||
      runtime.activeTool === 'draw-ambient-zone'
    ) {
      runtime.activeTool = 'select';
      runtime.pendingLight = null;
      runtime.pendingAmbientZone = null;
      runtime.draftAmbientZone = null;
    }
  }
  lightingAccordion.section.style.display = isGm ? '' : 'none';
  losAccordion.section.style.display = isGm ? '' : 'none';
  fogAccordion.section.style.display = isGm ? '' : 'none';
  objectsAccordion.section.style.display = isGm ? '' : 'none';
  automationsAccordion.section.style.display = isGm ? '' : 'none';
  menuWin.setTabVisible?.('Scene', isGm);
  menuWin.setTabVisible?.('Config', isGm);
  vttViewModeBtn.style.display = isGm ? '' : 'none';
  vttViewModeBtn.textContent = runtime.simulatePlayerView ? 'Player' : 'GM';
  vttViewModeBtn.classList.toggle('active', runtime.simulatePlayerView);
  syncVttHeader();
};
syncGmOnlySections();

vttLobbyBtn.addEventListener('click', () => {
  void returnToLobby();
});

const loginView = createLoginView((user) => {
  runtime.currentUser = user;
  applyThemeColor(getSavedThemeColor(user.id), user.id);
  syncVttHeader();
  loginView.hide();
  void lobbyView.show(user);
});

const lobbyView = createLobbyView({
  onEnterCampaign: async (campaignId, role) => {
    if (runtime.currentUser) {
      runtime.currentUser.campaignId = campaignId;
      runtime.currentUser.role = role;
      runtime.currentUser.membershipStatus = 'active';
    }
    lobbyView.hide();
    connectRealtimeSync();
    const requestedSceneParam = new URLSearchParams(window.location.search).get('scene');
    const requestedSceneId = requestedSceneParam ? Number(requestedSceneParam) : NaN;
    if (
      Number.isInteger(requestedSceneId) &&
      requestedSceneId > 0 &&
      (runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin)
    ) {
      await api.activateScene(requestedSceneId).catch(() => {});
    }
    await Promise.all([
      refreshActorsCharacters?.(),
      restoreState(syncAllUI),
    ]);
    applyViewModeAfterRestore();
    connectRealtimeSync();
    await Promise.all([
      refreshScenes(),
      refreshChat(),
      refreshConfig(),
      codexCtrl.refresh(undefined, true),
      handoutsCtrl.refresh(),
      automationsCtrl?.refreshAssets(),
      objectsCtrl?.refreshAssets(),
    ]);
  },
  onLogout: () => {
    void signOutToLogin();
  },
});

setAutomationEngineCallbacks({
  onAutomationsChanged: () => {
    automationsCtrl?.syncUI();
    objectBar?.sync(false);
  },
  onObjectsChanged: () => {
    objectsCtrl?.syncUI();
    objectBar?.sync(false);
  },
  onRefreshChat: async () => {
    await refreshChat();
  },
  onOpenCodex: async (query: string) => {
    const clean = query.trim();
    if (!clean) return;
    if (/^-?\d+$/.test(clean) || clean.includes('/')) {
      await codexCtrl.openRule(clean);
      syncCodexToggle();
      return;
    }
    try {
      const { rules } = await api.searchPf1eRules({ q: clean, limit: 1 });
      if (rules.length > 0) {
        await codexCtrl.openRule(rules[0].id);
        syncCodexToggle();
        return;
      }
    } catch {
      // fall through to slug lookup
    }
    await codexCtrl.openRule(clean);
    syncCodexToggle();
  },
});

initRealtimeSync({
  onUiSync: () => {
    syncAllUI();
  },
  onCombatSynced: () => {
    combatCtrl?.applySyncedCombat();
  },
  onChatMessage: (msg) => {
    combatCtrl?.handleChatMessage(msg);
    void refreshChat();
  },
  onChatCleared: () => {
    void refreshChat();
  },
  onCodexUpdated: () => {
    void codexCtrl.refresh(undefined, true);
  },
  onHandoutsUpdated: () => {
    void handoutsCtrl.refresh();
    void objectsCtrl?.refreshAssets();
  },
  onAutomationAssetsUpdated: () => {
    void automationsCtrl?.refreshAssets();
  },
  onHandoutLaunched: (handoutId, x, y) => {
    void handoutsCtrl.launchHandout(handoutId, { x, y });
  },
  onHandoutClosed: (handoutId) => {
    handoutsCtrl.closeLaunchedHandout(handoutId);
  },
  onRulesChanged: () => {
    void refreshConfig();
  },
  onCharactersChanged: () => {
    void refreshActorsCharacters?.();
  },
  onStatusChange: (status: SyncConnectionState) => {
    if (status === 'connected') {
      syncBadge.textContent = '● Live';
    } else if (status === 'connecting') {
      syncBadge.textContent = '◌ Sync';
    } else {
      syncBadge.textContent = runtime.currentUser ? '○ Offline' : '🔒 Auth';
    }
  },
});

applyThemeColor(getSavedThemeColor());

void (async () => {
  try {
    const { user } = await api.getMe();
    runtime.currentUser = user;
    if (user) {
      applyThemeColor(getSavedThemeColor(user.id), user.id);
    }
    syncVttHeader();
    if (!user) {
      loginView.show();
      return;
    }
    if (user.campaignId === null || user.campaignId === undefined) {
      await lobbyView.show(user);
      return;
    }
    connectRealtimeSync();
    const requestedSceneParam = new URLSearchParams(window.location.search).get('scene');
    const requestedSceneId = requestedSceneParam ? Number(requestedSceneParam) : NaN;
    if (
      Number.isInteger(requestedSceneId) &&
      requestedSceneId > 0 &&
      (runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin)
    ) {
      await api.activateScene(requestedSceneId).catch(() => {});
    }
    await Promise.all([
      refreshActorsCharacters?.(),
      restoreState(syncAllUI),
    ]);
    applyViewModeAfterRestore();
    connectRealtimeSync();
    await Promise.all([
      refreshScenes(),
      refreshChat(),
      refreshConfig(),
      codexCtrl.refresh(undefined, true),
      handoutsCtrl.refresh(),
      automationsCtrl?.refreshAssets(),
      objectsCtrl?.refreshAssets(),
    ]);
  } catch {
    loginView.show();
  }
})();
