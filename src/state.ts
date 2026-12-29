import type {
  ActiveDrag,
  ActiveRuler,
  ActiveVfxInstance,
  AutomationAsset,
  AutomationShapeKind,
  CameraState,
  CellCoord,
  DraftAmbientZone,
  DraftWall,
  FogState,
  GridState,
  LightPreset,
  LightSource,
  LightingState,
  LosState,
  MapObject,
  MapPing,
  PaintObject,
  PaintState,
  PendingAmbientZone,
  Pf1eCharacter,
  Pf1eSize,
  Point,
  RulesConfig,
  SceneAutomation,
  SpellTemplate,
  SpellTemplateKind,
  SyncedCombatState,
  Token,
  ToolMode,
  User,
  WallChainSession,
  WallDrawMode,
  WallSegment,
  WallSnapIndicator,
} from './types';

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 8;

export const grid: GridState = {
  size: 64,
  offsetX: 0,
  offsetY: 0,
  visible: true,
  color: '#ffffff',
  opacity: 0.25,
};

export const camera: CameraState = { x: 0, y: 0, zoom: 1 };

export const combatState: SyncedCombatState = {
  started: false,
  round: 0,
  activeKey: null,
  entries: [],
};

export const fog: FogState = {
  enabled: false,
  peek: false,
  tool: 'reveal',
  brushSize: 100,
};

function loadSavedWallPrefs(): { wallSnap: boolean; wallDrawMode: WallDrawMode } {
  try {
    const raw = localStorage.getItem('vtt-wall-prefs');
    if (raw) {
      const parsed = JSON.parse(raw) as {
        wallSnap?: boolean;
        wallDrawMode?: WallDrawMode;
      };
      const mode: WallDrawMode =
        parsed.wallDrawMode === 'chain' ||
        parsed.wallDrawMode === 'rect' ||
        parsed.wallDrawMode === 'ellipse'
          ? parsed.wallDrawMode
          : 'line';
      return {
        wallSnap: parsed.wallSnap !== false,
        wallDrawMode: mode,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { wallSnap: true, wallDrawMode: 'line' };
}

export function saveWallPrefs(): void {
  try {
    localStorage.setItem(
      'vtt-wall-prefs',
      JSON.stringify({
        wallSnap: los.wallSnap !== false,
        wallDrawMode: los.wallDrawMode ?? 'line',
      })
    );
  } catch {
    // ignore storage errors
  }
}

const initialWallPrefs = loadSavedWallPrefs();

export const los: LosState = {
  enabled: false,
  peek: false,
  wallSnap: initialWallPrefs.wallSnap,
  wallDrawMode: initialWallPrefs.wallDrawMode,
};

export const lighting: LightingState = {
  enabled: false,
  ambient: 'darkness',
  visionMode: 'normal',
  zones: [],
};

export const lights: LightSource[] = [];

export const tokens: Token[] = [];

export const walls: WallSegment[] = [];
export const paintObjects: PaintObject[] = [];
export const automations: SceneAutomation[] = [];
export const mapObjects: MapObject[] = [];
export const spellTemplates: SpellTemplate[] = [];
export const activePings: MapPing[] = [];
export const automationAssets: AutomationAsset[] = [];
export const activeVfx: ActiveVfxInstance[] = [];

export const activeDrags = new Map<number, ActiveDrag>();
export const activeFogStrokes = new Map<number, Point>();
export const activeRulers = new Map<number, ActiveRuler>();
export const navPointers = new Map<number, Point>();

export const fogCanvas = document.createElement('canvas');
const fogContext = fogCanvas.getContext('2d');
if (!fogContext) {
  throw new Error('Could not initialize 2D context for fog canvas');
}
export const fogCtx: CanvasRenderingContext2D = fogContext;

export const losMaskCanvas = document.createElement('canvas');
const losMaskContext = losMaskCanvas.getContext('2d');
if (!losMaskContext) {
  throw new Error('Could not initialize 2D context for LoS mask canvas');
}
export const losMaskCtx: CanvasRenderingContext2D = losMaskContext;

export const lightMaskCanvas = document.createElement('canvas');
const lightMaskContext = lightMaskCanvas.getContext('2d');
if (!lightMaskContext) {
  throw new Error('Could not initialize 2D context for light mask canvas');
}
export const lightMaskCtx: CanvasRenderingContext2D = lightMaskContext;

export const paintCanvas = document.createElement('canvas');
const paintContext = paintCanvas.getContext('2d', { willReadFrequently: true });
if (!paintContext) {
  throw new Error('Could not initialize 2D context for paint canvas');
}
export const paintCtx: CanvasRenderingContext2D = paintContext;

export const paintPreviewCanvas = document.createElement('canvas');
const paintPreviewContext = paintPreviewCanvas.getContext('2d');
if (!paintPreviewContext) {
  throw new Error('Could not initialize 2D context for paint preview canvas');
}
export const paintPreviewCtx: CanvasRenderingContext2D = paintPreviewContext;

export const mapBufferCanvas = document.createElement('canvas');
const mapBufferContext = mapBufferCanvas.getContext('2d');
if (!mapBufferContext) {
  throw new Error('Could not initialize 2D context for map buffer canvas');
}
export const mapBufferCtx: CanvasRenderingContext2D = mapBufferContext;

export const mapTailSnapshotCanvas = document.createElement('canvas');
const mapTailSnapshotContext = mapTailSnapshotCanvas.getContext('2d');
if (!mapTailSnapshotContext) {
  throw new Error('Could not initialize 2D context for map tail snapshot canvas');
}
export const mapTailSnapshotCtx: CanvasRenderingContext2D =
  mapTailSnapshotContext;

export const paintState: PaintState = {
  tool: 'brush',
  primaryColor: '#ef4444',
  secondaryColor: '#ffffff',
  size: 6,
  opacity: 1,
  fillMode: 'outline',
  fontSize: 24,
};

export interface AppRuntime {
  activeTool: ToolMode;
  selectedTokenId: number | null;
  selectedPaintObjectId: number | null;
  selectedWallId: number | null;
  selectedLightId: number | null;
  selectedAmbientZoneId: number | null;
  selectedAutomationId: number | null;
  selectedMapObjectId: number | null;
  selectedTemplateId: number | null;
  aoeSizeFt: number;
  pendingTemplateDraft: {
    kind: SpellTemplateKind;
    x: number;
    y: number;
    angleRad: number;
    sizeFt: number;
    dragging: boolean;
  } | null;
  testFiringAutomationIds: Set<number>;
  pendingLight: LightPreset | null;
  pendingAmbientZone: PendingAmbientZone | null;
  draftAmbientZone: DraftAmbientZone | null;
  pendingMapObject: {
    name: string;
    assetUrl: string;
    mediaKind: 'image' | 'video';
    handoutId?: number | null;
  } | null;
  pendingAutomationDraft: {
    shapeKind: AutomationShapeKind;
    startWorld: Point | null;
    currentWorld: Point | null;
    radiusFt: number;
    widthFt: number;
    templateKey?: string;
  } | null;
  cameraShake: { until: number; intensity: number } | null;
  cursorWorldPos: { x: number; y: number } | null;
  draftWall: DraftWall | null;
  wallChain: WallChainSession | null;
  wallSnapPreview: WallSnapIndicator | null;
  mapImage: HTMLImageElement | null;
  mapVideo: HTMLVideoElement | null;
  mapVideoStandby: HTMLVideoElement | null;
  mapIsAnimated: boolean;
  mapObjectUrl: string | null;
  mapBlob: Blob | null;
  activeSceneId: number | null;
  activeSceneName: string;
  currentUser: User | null;
  simulatePlayerView: boolean;
  charactersLoaded: boolean;
  fogDirty: boolean;
  paintDirty: boolean;
}

export const characterCacheById = new Map<number, Pf1eCharacter>();
export const campaignUsers: User[] = [];

export interface ResolvedTokenVision {
  lowLight: boolean;
  darkvisionFt: number;
  seeInDarkness: boolean;
}

export function isPcToken(token: Token): boolean {
  if (token.characterId !== null && token.characterId !== undefined) {
    const char = characterCacheById.get(token.characterId);
    if (char) {
      return char.category === 'pc';
    }
    return token.ownerId !== null && token.ownerId !== undefined;
  }
  return true;
}

export function canControlToken(token: Token): boolean {
  const u = runtime.currentUser;
  if (!u) return false;
  if (u.role === 'gm' || u.isAdmin) return true;
  if (Array.isArray(token.controlledBy)) {
    return token.controlledBy.includes(u.id);
  }
  return isPcToken(token) || token.ownerId === u.id;
}

export function hasPlayerVision(token: Token): boolean {
  if (token.hidden) return false;
  if (Array.isArray(token.controlledBy)) {
    return token.controlledBy.length > 0;
  }
  return isPcToken(token);
}

export function getTokenControlSummary(token: Token): string {
  if (!Array.isArray(token.controlledBy)) {
    return 'Default';
  }
  if (token.controlledBy.length === 0) {
    return 'GM Only';
  }
  if (token.controlledBy.length === 1) {
    const uid = token.controlledBy[0];
    const u = campaignUsers.find((usr) => usr.id === uid);
    return u ? u.displayName || u.username : '1 Player';
  }
  return `${token.controlledBy.length} Players`;
}

const LOW_LIGHT_RACES = new Set([
  'elf',
  'half-elf',
  'gnome',
  'catfolk',
  'kitsune',
  'merfolk',
  'nagaji',
  'suli',
  'sylph',
  'tengu',
  'vanara',
  'vishkanya',
]);

const DARKVISION_60_RACES = new Set([
  'dwarf',
  'half-orc',
  'orc',
  'aasimar',
  'tiefling',
  'dhampir',
  'goblin',
  'hobgoblin',
  'ifrit',
  'kobold',
  'oread',
  'ratfolk',
  'undine',
  'wayang',
]);

const DARKVISION_120_RACES = new Set(['drow', 'duergar']);

const BOTH_60_RACES = new Set(['fetchling', 'strix']);
const BOTH_120_RACES = new Set(['svirfneblin']);

export function resolveTokenVision(token: Token): ResolvedTokenVision {
  if (token.vision === 'normal') {
    return { lowLight: false, darkvisionFt: 0, seeInDarkness: false };
  }
  if (token.vision === 'low-light') {
    return { lowLight: true, darkvisionFt: 0, seeInDarkness: false };
  }
  if (token.vision === 'darkvision') {
    return { lowLight: false, darkvisionFt: 60, seeInDarkness: false };
  }

  let lowLight = false;
  let darkvisionFt = 0;
  let seeInDarkness = false;

  const char =
    token.characterId !== null && token.characterId !== undefined
      ? characterCacheById.get(token.characterId)
      : undefined;

  if (char) {
    const texts: string[] = [
      ...(char.senses ?? []),
      ...(char.traits ?? []).map((t) => `${t.name} ${t.summary ?? ''}`),
      ...(char.specialAbilities ?? []).map(
        (s) => `${s.name} ${s.summary ?? ''}`
      ),
      ...(char.feats ?? []).map((f) => `${f.name} ${f.summary ?? ''}`),
    ];

    for (const raw of texts) {
      if (/see in darkness/i.test(raw)) {
        seeInDarkness = true;
      }
      if (/low[-\s]?light/i.test(raw)) {
        lowLight = true;
      }
      const dvMatch = raw.match(/darkvision\s*(\d+)?/i);
      if (dvMatch) {
        const ft = dvMatch[1] ? Number(dvMatch[1]) : 60;
        if (Number.isFinite(ft) && ft > darkvisionFt) {
          darkvisionFt = ft;
        }
      }
    }

    const raceKey = (char.race ?? '').trim().toLowerCase();
    if (raceKey) {
      if (BOTH_120_RACES.has(raceKey)) {
        lowLight = true;
        darkvisionFt = Math.max(darkvisionFt, 120);
      } else if (BOTH_60_RACES.has(raceKey)) {
        lowLight = true;
        darkvisionFt = Math.max(darkvisionFt, 60);
      } else if (LOW_LIGHT_RACES.has(raceKey)) {
        lowLight = true;
      } else if (DARKVISION_120_RACES.has(raceKey)) {
        darkvisionFt = Math.max(darkvisionFt, 120);
      } else if (DARKVISION_60_RACES.has(raceKey)) {
        darkvisionFt = Math.max(darkvisionFt, 60);
      }
    }

    return { lowLight, darkvisionFt, seeInDarkness };
  }

  // Unlinked token convenience: check label race hint or global fallback
  const labelLower = token.label.trim().toLowerCase();
  if (/^(elf|half-elf|gnome)\b/.test(labelLower)) {
    lowLight = true;
  } else if (/^(dwarf|half-orc|orc|tiefling|aasimar)\b/.test(labelLower)) {
    darkvisionFt = 60;
  } else if (lighting.visionMode === 'low-light') {
    lowLight = true;
  } else if (lighting.visionMode === 'darkvision') {
    darkvisionFt = 60;
  }

  return { lowLight, darkvisionFt, seeInDarkness };
}

export const rulesConfig: RulesConfig = {
  diagonalRule: '5-10-5',
  feetPerSquare: 5,
  allowPlayerDoors: true,
};

export const runtime: AppRuntime = {
  activeTool: 'select',
  selectedTokenId: null,
  selectedPaintObjectId: null,
  selectedWallId: null,
  selectedLightId: null,
  selectedAmbientZoneId: null,
  selectedAutomationId: null,
  selectedMapObjectId: null,
  selectedTemplateId: null,
  aoeSizeFt: 20,
  pendingTemplateDraft: null,
  testFiringAutomationIds: new Set<number>(),
  pendingLight: null,
  pendingAmbientZone: null,
  draftAmbientZone: null,
  pendingMapObject: null,
  pendingAutomationDraft: null,
  cameraShake: null,
  cursorWorldPos: null,
  draftWall: null,
  wallChain: null,
  wallSnapPreview: null,
  mapImage: null,
  mapVideo: null,
  mapVideoStandby: null,
  mapIsAnimated: false,
  mapObjectUrl: null,
  mapBlob: null,
  activeSceneId: null,
  activeSceneName: 'Arena',
  currentUser: null,
  simulatePlayerView: false,
  charactersLoaded: false,
  fogDirty: false,
  paintDirty: false,
};

export function isEffectiveGmMapView(): boolean {
  return runtime.currentUser?.role === 'gm' && !runtime.simulatePlayerView;
}

export function clearMapMedia(): void {
  if (runtime.mapVideo) {
    runtime.mapVideo.pause();
    runtime.mapVideo.removeAttribute('src');
    runtime.mapVideo.load();
    runtime.mapVideo.remove();
    runtime.mapVideo = null;
  }
  if (runtime.mapVideoStandby) {
    runtime.mapVideoStandby.pause();
    runtime.mapVideoStandby.removeAttribute('src');
    runtime.mapVideoStandby.load();
    runtime.mapVideoStandby.remove();
    runtime.mapVideoStandby = null;
  }
  if (runtime.mapImage) {
    runtime.mapImage.remove();
    runtime.mapImage = null;
  }
  if (runtime.mapObjectUrl) {
    URL.revokeObjectURL(runtime.mapObjectUrl);
    runtime.mapObjectUrl = null;
  }
  runtime.mapBlob = null;
  runtime.mapIsAnimated = false;
}

export function getActiveMapSource(): HTMLImageElement | HTMLVideoElement | null {
  return runtime.mapVideo ?? runtime.mapImage;
}

export function getActiveMapDimensions(): {
  width: number;
  height: number;
} | null {
  if (runtime.mapVideo) {
    return {
      width: runtime.mapVideo.videoWidth,
      height: runtime.mapVideo.videoHeight,
    };
  }
  if (runtime.mapImage) {
    return {
      width: runtime.mapImage.naturalWidth || runtime.mapImage.width,
      height: runtime.mapImage.naturalHeight || runtime.mapImage.height,
    };
  }
  return null;
}

export function initPaintCanvas(w: number, h: number, preserve = false): void {
  let prev: HTMLCanvasElement | null = null;
  if (preserve && paintCanvas.width > 0 && paintCanvas.height > 0) {
    prev = document.createElement('canvas');
    prev.width = paintCanvas.width;
    prev.height = paintCanvas.height;
    prev.getContext('2d')?.drawImage(paintCanvas, 0, 0);
  }
  paintCanvas.width = w;
  paintCanvas.height = h;
  paintPreviewCanvas.width = w;
  paintPreviewCanvas.height = h;
  if (prev) {
    paintCtx.drawImage(prev, 0, 0);
  }
}

initPaintCanvas(2048, 2048, false);

export function initFogCanvas(w: number, h: number, fill = true): void {
  fogCanvas.width = w;
  fogCanvas.height = h;
  if (fill) {
    fogCtx.globalCompositeOperation = 'source-over';
    fogCtx.fillStyle = '#030407';
    fogCtx.fillRect(0, 0, w, h);
  }
}

initFogCanvas(2048, 2048, true);

export function getTokenRadius(): number {
  return grid.size * 0.4;
}

export const PF1E_SIZES: readonly Pf1eSize[] = [
  'Fine',
  'Diminutive',
  'Tiny',
  'Small',
  'Medium',
  'Large',
  'Huge',
  'Gargantuan',
  'Colossal',
];

export function getTokenRadiusForPf1eSize(size?: Pf1eSize | string): number {
  switch (size) {
    case 'Fine':
      return grid.size * 0.2;
    case 'Diminutive':
      return grid.size * 0.25;
    case 'Tiny':
      return grid.size * 0.3;
    case 'Small':
      return grid.size * 0.34;
    case 'Large':
      return grid.size * 0.9;
    case 'Huge':
      return grid.size * 1.4;
    case 'Gargantuan':
      return grid.size * 1.9;
    case 'Colossal':
      return grid.size * 2.9;
    case 'Medium':
    default:
      return grid.size * 0.4;
  }
}

export function getPf1eSizeForToken(token: Token): Pf1eSize {
  if (typeof token.size === 'number' && Number.isFinite(token.size)) {
    let best: Pf1eSize = 'Medium';
    let bestDiff = Infinity;
    for (const sz of PF1E_SIZES) {
      const diff = Math.abs(getTokenRadiusForPf1eSize(sz) - token.size);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = sz;
      }
    }
    return best;
  }
  if (token.characterId !== null && token.characterId !== undefined) {
    const char = characterCacheById.get(token.characterId);
    if (char?.size) return char.size;
  }
  return 'Medium';
}

export function screenToWorld(sx: number, sy: number): Point {
  const rect = document.getElementById('table')?.getBoundingClientRect();
  return {
    x: (sx - (rect?.left ?? 0) - camera.x) / camera.zoom,
    y: (sy - (rect?.top ?? 0) - camera.y) / camera.zoom,
  };
}

export function zoomAt(sx: number, sy: number, newZoom: number): void {
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, newZoom));
  const wx = (sx - camera.x) / camera.zoom;
  const wy = (sy - camera.y) / camera.zoom;
  camera.zoom = clamped;
  camera.x = sx - wx * camera.zoom;
  camera.y = sy - wy * camera.zoom;
}

export function worldToCell(wx: number, wy: number): CellCoord {
  return {
    col: Math.floor((wx - grid.offsetX) / grid.size),
    row: Math.floor((wy - grid.offsetY) / grid.size),
  };
}

export function cellToWorldCenter(col: number, row: number): Point {
  return {
    x: col * grid.size + grid.offsetX + grid.size / 2,
    y: row * grid.size + grid.offsetY + grid.size / 2,
  };
}

export function snapHalfGrid(wx: number, wy: number): Point {
  const step = grid.size / 2;
  return {
    x: Math.round((wx - grid.offsetX) / step) * step + grid.offsetX,
    y: Math.round((wy - grid.offsetY) / step) * step + grid.offsetY,
  };
}

export function snapToGrid(token: Token): void {
  const r = token.size ?? getTokenRadius();
  const squares = Math.max(1, Math.round((r * 2) / grid.size));
  if (squares % 2 === 0) {
    token.x =
      Math.round((token.x - grid.offsetX) / grid.size) * grid.size +
      grid.offsetX;
    token.y =
      Math.round((token.y - grid.offsetY) / grid.size) * grid.size +
      grid.offsetY;
  } else {
    token.x =
      Math.floor((token.x - grid.offsetX) / grid.size) * grid.size +
      grid.offsetX +
      grid.size / 2;
    token.y =
      Math.floor((token.y - grid.offsetY) / grid.size) * grid.size +
      grid.offsetY +
      grid.size / 2;
  }
}
