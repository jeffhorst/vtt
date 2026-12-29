import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { getSessionUser, parseCookies, type AuthUser, type UserRole } from './auth.js';
import { db, recordAuditLog } from './db.js';

export interface ServerToken {
  id: number;
  ownerId: number | null;
  controlledBy?: number[] | null;
  characterId?: number | null;
  x: number;
  y: number;
  color: string;
  label: string;
  size?: number;
  rotation?: number;
  vision?: string | null;
  hidden?: boolean;
  avatarUrl?: string | null;
  avatarX?: number;
  avatarY?: number;
  avatarZoom?: number;
  version: number;
  lockUserId?: number;
  lockExpiresAt?: number;
}

export interface ServerWall {
  id: number;
  type: 'wall' | 'door';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mx?: number | null;
  my?: number | null;
  groupId?: string | null;
  open: boolean;
  secret: boolean;
  revealed: boolean;
  version: number;
}

export interface ServerCombatEntry {
  key: string;
  label: string;
  tokenIds: number[];
  characterId?: number | null;
  init: number | null;
  hp?: number | null;
  maxHp?: number | null;
  conditions?: string[];
  hidden?: boolean;
}

export interface ServerCombatState {
  started: boolean;
  round: number;
  activeKey: string | null;
  entries: ServerCombatEntry[];
}

export interface ServerSceneState {
  id: number;
  campaignId: number;
  name: string;
  version: number;
  updatedAt: string;
  hasMap: boolean;
  hasFog: boolean;
  hasPaint: boolean;
  grid: {
    size: number;
    offsetX: number;
    offsetY: number;
    visible: boolean;
    color?: string;
    opacity?: number;
  };
  camera: { x: number; y: number; zoom: number };
  fog: { enabled: boolean; peek: boolean; brushSize: number };
  los: { enabled: boolean; peek: boolean; wallSnap?: boolean };
  lighting: {
    enabled: boolean;
    ambient: 'bright' | 'normal' | 'dim' | 'darkness';
    zones?: Array<{
      id: number;
      name: string;
      shape: 'rect' | 'circle';
      ambient: 'bright' | 'normal' | 'dim' | 'darkness';
      enabled: boolean;
      x: number;
      y: number;
      w: number;
      h: number;
    }>;
  };
  tokens: ServerToken[];
  walls: ServerWall[];
  paintObjects: unknown[];
  lights: unknown[];
  automations: unknown[];
  mapObjects: unknown[];
  combat: ServerCombatState;
}

export type SyncDeltaOp =
  | {
      type: 'token:move';
      id: number;
      x: number;
      y: number;
      size?: number;
      rotation?: number;
      version: number;
    }
  | { type: 'token:add'; token: ServerToken }
  | { type: 'token:color'; id: number; color: string; version: number }
  | { type: 'token:rename'; id: number; label: string; version: number }
  | { type: 'token:vision'; id: number; vision: string | null; version: number }
  | { type: 'token:hidden'; id: number; hidden: boolean; version: number }
  | {
      type: 'token:control';
      id: number;
      controlledBy: number[] | null;
      version: number;
    }
  | {
      type: 'token:avatar';
      id: number;
      avatarUrl: string | null;
      avatarX?: number;
      avatarY?: number;
      avatarZoom?: number;
      version: number;
    }
  | { type: 'token:delete'; id: number }
  | { type: 'wall:add'; wall: ServerWall }
  | { type: 'wall:add-many'; walls: ServerWall[] }
  | { type: 'wall:update'; wall: ServerWall }
  | { type: 'wall:update-many'; walls: ServerWall[] }
  | { type: 'wall:delete'; id: number }
  | { type: 'wall:delete-many'; ids: number[] }
  | { type: 'wall:clear' }
  | { type: 'door:toggle'; id: number; open: boolean; version: number }
  | { type: 'paint:sync'; paintObjects: unknown[] }
  | { type: 'lights:sync'; lights: unknown[] }
  | { type: 'combat:sync'; combat: ServerCombatState }
  | {
      type: 'camera:focus';
      x: number;
      y: number;
      zoom?: number;
      targetRole?: 'all' | 'player' | 'gm';
    }
  | { type: 'templates:sync'; templates: unknown[] }
  | { type: 'map:ping'; x: number; y: number; color: string; label: string }
  | { type: 'automations:sync'; automations: unknown[] }
  | { type: 'objects:sync'; mapObjects: unknown[] }
  | { type: 'automation:event'; payload: Record<string, unknown> }
  | {
      type: 'lighting:update';
      lighting: ServerSceneState['lighting'];
    }
  | { type: 'grid:update'; grid: ServerSceneState['grid'] }
  | { type: 'fog:update'; fog: ServerSceneState['fog'] }
  | { type: 'los:update'; los: ServerSceneState['los'] }
  | { type: 'blob:updated'; layer: 'map' | 'fog' | 'paint'; timestamp: number }
  | { type: 'rule:updated'; key: string; value: Record<string, unknown> }
  | {
      type: 'chat:message';
      message: {
        id: number;
        senderName: string;
        message: string;
        rollResult: string | null;
        createdAt: string;
      };
    }
  | { type: 'chat:cleared' }
  | { type: 'codex:updated' }
  | { type: 'handout:updated' }
  | { type: 'automation-assets:updated' }
  | {
      type: 'handout:launch';
      handoutId: number;
      x?: number;
      y?: number;
    }
  | {
      type: 'handout:close';
      handoutId: number;
    };

interface LoggedDelta {
  seq: number;
  sceneId: number;
  op: SyncDeltaOp;
  actorId: number;
}

export interface CampaignEventEntry {
  eventId: number;
  seq: number;
  sceneId: number;
  actorId: number;
  timestamp: string;
  op: SyncDeltaOp;
}

interface CampaignRuntime {
  campaignId: number;
  activeScene: ServerSceneState | null;
  deltaLog: LoggedDelta[];
  eventLog: CampaignEventEntry[];
  nextEventId: number;
  currentSeq: number;
  dirtyMeta: boolean;
  dirtyTokens: boolean;
  dirtyWalls: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_DELTA_LOG = 300;
const MAX_EVENT_LOG = 250;
const campaignRuntimes = new Map<number, CampaignRuntime>();

function getCampaignRuntime(campaignId: number): CampaignRuntime {
  let rt = campaignRuntimes.get(campaignId);
  if (!rt) {
    rt = {
      campaignId,
      activeScene: null,
      deltaLog: [],
      eventLog: [],
      nextEventId: 1,
      currentSeq: 1,
      dirtyMeta: false,
      dirtyTokens: false,
      dirtyWalls: false,
      flushTimer: null,
    };
    campaignRuntimes.set(campaignId, rt);
  }
  return rt;
}

export function markCampaignSceneDirty(
  campaignId: number,
  flags: { meta?: boolean; tokens?: boolean; walls?: boolean }
): void {
  const rt = getCampaignRuntime(campaignId);
  if (flags.meta) rt.dirtyMeta = true;
  if (flags.tokens) rt.dirtyTokens = true;
  if (flags.walls) rt.dirtyWalls = true;
  scheduleAuthoritativeFlush(rt);
}

export function getCampaignEvents(
  campaignId: number,
  sinceEventId = 0
): CampaignEventEntry[] {
  const rt = getCampaignRuntime(campaignId);
  return rt.eventLog.filter((e) => e.eventId > sinceEventId);
}

function isAllowPlayerDoorsEnabled(campaignId: number): boolean {
  const row = db
    .prepare('SELECT value_json FROM rules WHERE campaign_id = ? AND key = ?')
    .get(campaignId, 'allow_player_doors') as
    | { value_json: string }
    | undefined;
  if (!row) return true;
  try {
    const parsed = JSON.parse(row.value_json) as { enabled?: boolean };
    return Boolean(parsed.enabled);
  } catch {
    return true;
  }
}

export function loadSceneFromDb(
  campaignId: number,
  sceneId?: number
): ServerSceneState | null {
  const rt = getCampaignRuntime(campaignId);
  flushAuthoritativeStateNow(campaignId);

  const query = sceneId
    ? `SELECT id, campaign_id, name, version, grid_json, camera_json, fog_json, los_json,
              paint_objects_json, lighting_json, lights_json, automations_json, map_objects_json, combat_json,
              (map_storage_path IS NOT NULL OR map_blob IS NOT NULL) AS has_map,
              (fog_storage_path IS NOT NULL OR fog_blob IS NOT NULL) AS has_fog,
              (paint_storage_path IS NOT NULL OR paint_blob IS NOT NULL) AS has_paint,
              updated_at
       FROM scenes WHERE campaign_id = ? AND id = ? LIMIT 1`
    : `SELECT id, campaign_id, name, version, grid_json, camera_json, fog_json, los_json,
              paint_objects_json, lighting_json, lights_json, automations_json, map_objects_json, combat_json,
              (map_storage_path IS NOT NULL OR map_blob IS NOT NULL) AS has_map,
              (fog_storage_path IS NOT NULL OR fog_blob IS NOT NULL) AS has_fog,
              (paint_storage_path IS NOT NULL OR paint_blob IS NOT NULL) AS has_paint,
              updated_at
       FROM scenes WHERE campaign_id = ? AND is_active = 1 LIMIT 1`;

  let row = (sceneId
    ? db.prepare(query).get(campaignId, sceneId)
    : db.prepare(query).get(campaignId)) as
    | {
        id: number;
        campaign_id: number;
        name: string;
        version: number;
        grid_json: string;
        camera_json: string;
        fog_json: string;
        los_json: string;
        paint_objects_json: string;
        lighting_json: string;
        lights_json: string;
        automations_json: string;
        map_objects_json: string;
        combat_json?: string;
        has_map: number;
        has_fog: number;
        has_paint: number;
        updated_at: string;
      }
    | undefined;

  if (!row && !sceneId) {
    row = db
      .prepare(
        `SELECT id, campaign_id, name, version, grid_json, camera_json, fog_json, los_json,
                paint_objects_json, lighting_json, lights_json, automations_json, map_objects_json, combat_json,
                (map_storage_path IS NOT NULL OR map_blob IS NOT NULL) AS has_map,
                (fog_storage_path IS NOT NULL OR fog_blob IS NOT NULL) AS has_fog,
                (paint_storage_path IS NOT NULL OR paint_blob IS NOT NULL) AS has_paint,
                updated_at
         FROM scenes WHERE campaign_id = ? ORDER BY id ASC LIMIT 1`
      )
      .get(campaignId) as typeof row;
  }

  if (!row) return null;

  const tokens = (
    db
      .prepare(
        'SELECT id, owner_id, controlled_by_json, character_id, x, y, color, label, size, rotation, vision, hidden, avatar_url, avatar_x, avatar_y, avatar_zoom, version FROM tokens WHERE scene_id = ? ORDER BY id ASC'
      )
      .all(row.id) as Array<{
      id: number;
      owner_id: number | null;
      controlled_by_json: string | null;
      character_id: number | null;
      x: number;
      y: number;
      color: string;
      label: string;
      size: number | null;
      rotation: number | null;
      vision: string | null;
      hidden: number | null;
      avatar_url: string | null;
      avatar_x: number | null;
      avatar_y: number | null;
      avatar_zoom: number | null;
      version: number;
    }>
  ).map((t) => {
    const controlledBy = parseControlledByJson(t.controlled_by_json);
    return {
      id: t.id,
      ownerId: t.owner_id,
      ...(controlledBy !== null ? { controlledBy } : {}),
      characterId: t.character_id,
      x: t.x,
      y: t.y,
      color: t.color,
      label: t.label,
      ...(t.size ? { size: t.size } : {}),
      ...(typeof t.rotation === 'number' && t.rotation !== 0 ? { rotation: t.rotation } : {}),
      ...(t.vision ? { vision: t.vision } : {}),
      ...(t.hidden ? { hidden: Boolean(t.hidden) } : {}),
      ...(t.avatar_url ? { avatarUrl: t.avatar_url } : {}),
      ...(typeof t.avatar_x === 'number' ? { avatarX: t.avatar_x } : {}),
      ...(typeof t.avatar_y === 'number' ? { avatarY: t.avatar_y } : {}),
      ...(typeof t.avatar_zoom === 'number'
        ? { avatarZoom: t.avatar_zoom }
        : {}),
      version: t.version || 1,
    };
  });

  const walls = (
    db
      .prepare(
        'SELECT id, type, x1, y1, x2, y2, mx, my, group_id, open, secret, revealed, version FROM walls WHERE scene_id = ? ORDER BY id ASC'
      )
      .all(row.id) as Array<{
      id: number;
      type: 'wall' | 'door';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      mx: number | null;
      my: number | null;
      group_id: string | null;
      open: number;
      secret: number;
      revealed: number;
      version: number;
    }>
  ).map((w) => {
    const wType = w.type === 'door' ? ('door' as const) : ('wall' as const);
    return {
      id: w.id,
      type: wType,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      mx: typeof w.mx === 'number' ? w.mx : null,
      my: typeof w.my === 'number' ? w.my : null,
      groupId: wType === 'wall' ? w.group_id ?? null : null,
      open: Boolean(w.open),
      secret: Boolean(w.secret),
      revealed: Boolean(w.revealed),
      version: w.version || 1,
    };
  });

  rt.activeScene = {
    id: row.id,
    campaignId: row.campaign_id,
    name: row.name,
    version: row.version || 1,
    updatedAt: row.updated_at,
    hasMap: Boolean(row.has_map),
    hasFog: Boolean(row.has_fog),
    hasPaint: Boolean(row.has_paint),
    grid: JSON.parse(row.grid_json),
    camera: JSON.parse(row.camera_json),
    fog: JSON.parse(row.fog_json),
    los: JSON.parse(row.los_json),
    lighting: JSON.parse(
      row.lighting_json || '{"enabled":false,"ambient":"darkness"}'
    ),
    tokens,
    walls,
    paintObjects: JSON.parse(row.paint_objects_json || '[]') as unknown[],
    lights: JSON.parse(row.lights_json || '[]') as unknown[],
    automations: JSON.parse(row.automations_json || '[]') as unknown[],
    mapObjects: JSON.parse(row.map_objects_json || '[]') as unknown[],
    combat: (() => {
      try {
        const parsed = JSON.parse(
          row.combat_json || '{"started":false,"round":0,"activeKey":null,"entries":[]}'
        ) as Partial<ServerCombatState>;
        return {
          started: Boolean(parsed.started),
          round: typeof parsed.round === 'number' ? parsed.round : 0,
          activeKey: typeof parsed.activeKey === 'string' ? parsed.activeKey : null,
          entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        };
      } catch {
        return { started: false, round: 0, activeKey: null, entries: [] };
      }
    })(),
  };

  rt.currentSeq = Math.max(rt.currentSeq, rt.activeScene.version);
  return rt.activeScene;
}

export function getAuthoritativeScene(
  campaignId: number
): ServerSceneState | null {
  const rt = getCampaignRuntime(campaignId);
  if (!rt.activeScene) {
    return loadSceneFromDb(campaignId);
  }
  return rt.activeScene;
}

function filterHiddenPaintObjects(list: unknown[]): unknown[] {
  return list.filter(
    (obj) =>
      !(
        typeof obj === 'object' &&
        obj !== null &&
        Boolean((obj as Record<string, unknown>).hiddenFromPlayers)
      )
  );
}

function filterHiddenMapObjects(list: unknown[]): unknown[] {
  return list.filter(
    (obj) =>
      !(
        typeof obj === 'object' &&
        obj !== null &&
        Boolean((obj as Record<string, unknown>).hidden)
      )
  );
}

function filterGmOnlyAutomations(list: unknown[]): unknown[] {
  return list.filter(
    (obj) =>
      !(
        typeof obj === 'object' &&
        obj !== null &&
        (obj as Record<string, unknown>).visibility === 'gm-only'
      )
  );
}

function sanitizeWallForPlayer(w: ServerWall): ServerWall {
  if (w.type === 'door' && w.secret && !w.revealed) {
    return { ...w, type: 'wall', secret: false, open: false, revealed: false };
  }
  return w;
}

function filterCombatForPlayer(
  combat: ServerCombatState,
  sceneTokens: ServerToken[]
): ServerCombatState {
  const hiddenTokenIds = new Set(
    sceneTokens.filter((t) => t.hidden).map((t) => t.id)
  );
  const visibleEntries = combat.entries
    .filter((e) => {
      if (e.hidden) return false;
      if (e.tokenIds.length > 0 && e.tokenIds.every((tid) => hiddenTokenIds.has(tid))) {
        return false;
      }
      return true;
    })
    .map((e) => ({
      ...e,
      tokenIds: e.tokenIds.filter((tid) => !hiddenTokenIds.has(tid)),
      hidden: false,
    }));
  const activeVisible = visibleEntries.some((e) => e.key === combat.activeKey)
    ? combat.activeKey
    : null;
  return {
    started: combat.started,
    round: combat.round,
    activeKey: activeVisible,
    entries: visibleEntries,
  };
}

export function serializeSceneForRole(
  scene: ServerSceneState,
  role: UserRole
): ServerSceneState & { isActive: boolean; seq: number } {
  const rt = getCampaignRuntime(scene.campaignId);
  const isGm = role === 'gm';
  const rawTokens = isGm
    ? scene.tokens
    : scene.tokens.filter((t) => !t.hidden);
  return {
    ...scene,
    isActive: true,
    seq: rt.currentSeq,
    fog: {
      ...scene.fog,
      peek: isGm ? scene.fog.peek : false,
    },
    los: {
      ...scene.los,
      peek: isGm ? scene.los.peek : false,
    },
    tokens: rawTokens.map(
      ({ lockUserId: _lu, lockExpiresAt: _le, ...t }) => t
    ),
    walls: isGm ? scene.walls : scene.walls.map(sanitizeWallForPlayer),
    paintObjects: isGm
      ? scene.paintObjects
      : filterHiddenPaintObjects(scene.paintObjects),
    mapObjects: isGm
      ? scene.mapObjects
      : filterHiddenMapObjects(scene.mapObjects),
    automations: isGm
      ? scene.automations
      : filterGmOnlyAutomations(scene.automations),
    combat: isGm
      ? scene.combat
      : filterCombatForPlayer(scene.combat, scene.tokens),
  };
}

function sanitizeDeltaForRole(
  op: SyncDeltaOp,
  role: UserRole,
  sceneTokens: ServerToken[] = []
): SyncDeltaOp {
  if (role === 'gm') return op;
  if (op.type === 'combat:sync') {
    return {
      type: 'combat:sync',
      combat: filterCombatForPlayer(op.combat, sceneTokens),
    };
  }
  if (op.type === 'fog:update') {
    return { type: 'fog:update', fog: { ...op.fog, peek: false } };
  }
  if (op.type === 'los:update') {
    return { type: 'los:update', los: { ...op.los, peek: false } };
  }
  if (op.type === 'paint:sync') {
    return { type: 'paint:sync', paintObjects: filterHiddenPaintObjects(op.paintObjects) };
  }
  if (op.type === 'objects:sync') {
    return { type: 'objects:sync', mapObjects: filterHiddenMapObjects(op.mapObjects) };
  }
  if (op.type === 'automations:sync') {
    return { type: 'automations:sync', automations: filterGmOnlyAutomations(op.automations) };
  }
  if (op.type === 'wall:add') {
    return { type: 'wall:add', wall: sanitizeWallForPlayer(op.wall) };
  }
  if (op.type === 'wall:update') {
    return { type: 'wall:update', wall: sanitizeWallForPlayer(op.wall) };
  }
  return op;
}

export function flushAuthoritativeStateNow(campaignId?: number): void {
  const targets =
    campaignId !== undefined
      ? [getCampaignRuntime(campaignId)]
      : Array.from(campaignRuntimes.values());

  for (const rt of targets) {
    if (rt.flushTimer) {
      clearTimeout(rt.flushTimer);
      rt.flushTimer = null;
    }
    if (!rt.activeScene || (!rt.dirtyMeta && !rt.dirtyTokens && !rt.dirtyWalls)) {
      continue;
    }

    const scene = rt.activeScene;
    const now = new Date().toISOString();
    scene.updatedAt = now;

    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE scenes
         SET grid_json = ?, camera_json = ?, fog_json = ?, los_json = ?,
             paint_objects_json = ?, lighting_json = ?, lights_json = ?,
             automations_json = ?, map_objects_json = ?, combat_json = ?,
             version = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        JSON.stringify(scene.grid),
        JSON.stringify(scene.camera),
        JSON.stringify(scene.fog),
        JSON.stringify(scene.los),
        JSON.stringify(scene.paintObjects),
        JSON.stringify(scene.lighting),
        JSON.stringify(scene.lights),
        JSON.stringify(scene.automations),
        JSON.stringify(scene.mapObjects ?? []),
        JSON.stringify(scene.combat ?? { started: false, round: 0, activeKey: null, entries: [] }),
        scene.version,
        now,
        scene.id
      );

      if (rt.dirtyTokens) {
        db.prepare('DELETE FROM tokens WHERE scene_id = ?').run(scene.id);
        const ins = db.prepare(
          'INSERT INTO tokens (id, scene_id, owner_id, controlled_by_json, character_id, x, y, color, label, size, rotation, vision, hidden, avatar_url, avatar_x, avatar_y, avatar_zoom, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const t of scene.tokens) {
          ins.run(
            t.id,
            scene.id,
            t.ownerId,
            t.controlledBy !== undefined && t.controlledBy !== null
              ? JSON.stringify(t.controlledBy)
              : null,
            t.characterId ?? null,
            t.x,
            t.y,
            t.color,
            t.label,
            t.size ?? null,
            typeof t.rotation === 'number' && Number.isFinite(t.rotation)
              ? t.rotation
              : 0,
            t.vision ?? null,
            t.hidden ? 1 : 0,
            t.avatarUrl ?? null,
            t.avatarX ?? null,
            t.avatarY ?? null,
            t.avatarZoom ?? null,
            t.version
          );
        }
      }

      if (rt.dirtyWalls) {
        db.prepare('DELETE FROM walls WHERE scene_id = ?').run(scene.id);
        const ins = db.prepare(
          'INSERT INTO walls (id, scene_id, type, x1, y1, x2, y2, mx, my, group_id, open, secret, revealed, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const w of scene.walls) {
          ins.run(
            w.id,
            scene.id,
            w.type,
            w.x1,
            w.y1,
            w.x2,
            w.y2,
            typeof w.mx === 'number' ? w.mx : null,
            typeof w.my === 'number' ? w.my : null,
            w.type === 'wall' && w.groupId ? w.groupId : null,
            w.open ? 1 : 0,
            w.secret ? 1 : 0,
            w.revealed ? 1 : 0,
            w.version
          );
        }
      }

      db.exec('COMMIT');
      rt.dirtyMeta = false;
      rt.dirtyTokens = false;
      rt.dirtyWalls = false;
    } catch (err) {
      db.exec('ROLLBACK');
      console.warn('Failed to flush authoritative state:', err);
    }
  }
}

function scheduleAuthoritativeFlush(rt: CampaignRuntime): void {
  if (rt.flushTimer) return;
  rt.flushTimer = setTimeout(() => {
    flushAuthoritativeStateNow(rt.campaignId);
  }, 400);
}

// --- WebSocket Clients & Broadcasting ---
interface ConnectedClient {
  ws: WebSocket;
  user: AuthUser;
  campaignId: number;
  sessionToken: string | null;
  msgTimestamps: number[];
  isAlive: boolean;
}

const clients = new Set<ConnectedClient>();

export function broadcastDelta(
  campaignId: number,
  op: SyncDeltaOp,
  actorId: number,
  excludeWs?: WebSocket,
  ackMeta?: { reqId?: unknown; version?: number }
): number {
  const rt = getCampaignRuntime(campaignId);
  const EPHEMERAL_OPS = new Set([
    'map:ping',
    'camera:focus',
    'templates:sync',
    'chat:message',
    'handout:launch',
    'handout:close',
    'handout:updated',
    'automation:event',
  ]);
  const isEphemeral = EPHEMERAL_OPS.has(op.type);

  const scene = getAuthoritativeScene(campaignId);
  const sceneId = scene?.id ?? 0;
  rt.currentSeq++;
  if (scene && !isEphemeral) {
    scene.version = rt.currentSeq;
    rt.dirtyMeta = true;
  }

  rt.deltaLog.push({ seq: rt.currentSeq, sceneId, op, actorId });
  if (rt.deltaLog.length > MAX_DELTA_LOG) {
    rt.deltaLog.shift();
  }

  rt.eventLog.push({
    eventId: rt.nextEventId++,
    seq: rt.currentSeq,
    sceneId,
    actorId,
    timestamp: new Date().toISOString(),
    op,
  });
  if (rt.eventLog.length > MAX_EVENT_LOG) {
    rt.eventLog.shift();
  }

  for (const client of clients) {
    if (
      client.campaignId !== campaignId ||
      client.ws === excludeWs ||
      client.ws.readyState !== WebSocket.OPEN
    ) {
      continue;
    }
    // Suppress deltas targeting hidden tokens for non-GM clients
    if (client.user.role !== 'gm' && scene) {
      if (op.type === 'token:add' && op.token.hidden) {
        continue;
      }
      if (
        (op.type === 'token:move' ||
          op.type === 'token:color' ||
          op.type === 'token:rename' ||
          op.type === 'token:vision' ||
          op.type === 'token:avatar' ||
          op.type === 'token:control') &&
        scene.tokens.find((t) => t.id === op.id)?.hidden
      ) {
        continue;
      }
    }
    if (op.type === 'camera:focus') {
      const targetRole = op.targetRole ?? 'all';
      if (targetRole !== 'all' && client.user.role !== targetRole) {
        continue;
      }
    }
    const safeOp = sanitizeDeltaForRole(op, client.user.role, scene?.tokens ?? []);
    client.ws.send(
      JSON.stringify({
        type: 'sync:delta',
        seq: rt.currentSeq,
        sceneId,
        actorId,
        op: safeOp,
      })
    );
  }

  if (excludeWs && excludeWs.readyState === WebSocket.OPEN) {
    excludeWs.send(
      JSON.stringify({
        type: 'sync:ack',
        seq: rt.currentSeq,
        ...(ackMeta?.reqId !== undefined ? { reqId: ackMeta.reqId } : {}),
        ...(ackMeta?.version !== undefined ? { version: ackMeta.version } : {}),
      })
    );
  }

  if (!isEphemeral) {
    scheduleAuthoritativeFlush(rt);
  }
  return rt.currentSeq;
}

export function broadcastTokenHidden(
  campaignId: number,
  token: ServerToken,
  actorId: number
): number {
  const rt = getCampaignRuntime(campaignId);
  const scene = getAuthoritativeScene(campaignId);
  if (!scene) return rt.currentSeq;
  const hidden = Boolean(token.hidden);
  rt.dirtyTokens = true;
  rt.currentSeq++;
  scene.version = rt.currentSeq;
  rt.dirtyMeta = true;
  const { lockUserId: _lu, lockExpiresAt: _le, ...cleanToken } = token;

  rt.eventLog.push({
    eventId: rt.nextEventId++,
    seq: rt.currentSeq,
    sceneId: scene.id,
    actorId,
    timestamp: new Date().toISOString(),
    op: { type: 'token:hidden', id: token.id, hidden, version: token.version },
  });
  if (rt.eventLog.length > MAX_EVENT_LOG) {
    rt.eventLog.shift();
  }

  for (const c of clients) {
    if (c.campaignId !== campaignId || c.ws.readyState !== WebSocket.OPEN) {
      continue;
    }
    const op: SyncDeltaOp =
      c.user.role === 'gm'
        ? { type: 'token:hidden', id: token.id, hidden, version: token.version }
        : hidden
        ? { type: 'token:delete', id: token.id }
        : { type: 'token:add', token: cleanToken };
    c.ws.send(
      JSON.stringify({
        type: 'sync:delta',
        seq: rt.currentSeq,
        sceneId: scene.id,
        actorId,
        op,
      })
    );
  }
  scheduleAuthoritativeFlush(rt);
  return rt.currentSeq;
}

export function broadcastGlobalEvent(payload: Record<string, unknown>): void {
  const raw = JSON.stringify(payload);
  for (const client of clients) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(raw);
    }
  }
}

export function broadcastSnapshotToAll(campaignId: number): void {
  const rt = getCampaignRuntime(campaignId);
  const scene = getAuthoritativeScene(campaignId);
  if (!scene) return;
  rt.currentSeq++;
  scene.version = rt.currentSeq;

  for (const client of clients) {
    if (
      client.campaignId !== campaignId ||
      client.ws.readyState !== WebSocket.OPEN
    ) {
      continue;
    }
    client.ws.send(
      JSON.stringify({
        type: 'sync:snapshot',
        seq: rt.currentSeq,
        scene: serializeSceneForRole(scene, client.user.role),
      })
    );
  }
}

export function markBlobUpdated(
  campaignId: number,
  layer: 'map' | 'fog' | 'paint',
  actorId: number,
  sceneId?: number
): void {
  const scene = getAuthoritativeScene(campaignId);
  if (scene && sceneId !== undefined && scene.id !== sceneId) {
    // Non-active scene updated; do not trigger reload on the active scene
    return;
  }
  if (scene) {
    if (layer === 'map') scene.hasMap = true;
    if (layer === 'fog') scene.hasFog = true;
    if (layer === 'paint') scene.hasPaint = true;
  }
  broadcastDelta(
    campaignId,
    { type: 'blob:updated', layer, timestamp: Date.now() },
    actorId
  );
}

function isFiniteCoord(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 100000;
}

function parseControlledByJson(raw: string | null | undefined): number[] | null {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return normalizeControlledBy(parsed);
  } catch {
    return null;
  }
}

function normalizeControlledBy(raw: unknown): number[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return null;
  const out: number[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    const n = Number(item);
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
      if (out.length >= 64) break;
    }
  }
  return out;
}

function canUserControlServerToken(
  user: AuthUser,
  token: ServerToken
): boolean {
  if (user.role === 'gm' || user.isAdmin) return true;
  if (Array.isArray(token.controlledBy)) {
    return token.controlledBy.includes(user.id);
  }
  if (token.ownerId === user.id) return true;
  if (token.characterId !== null && token.characterId !== undefined) {
    const row = db
      .prepare('SELECT category FROM characters WHERE id = ?')
      .get(token.characterId) as { category: string } | undefined;
    if (row) {
      return row.category === 'pc';
    }
  }
  return !token.hidden;
}

export function doesUserControlCharacterToken(
  user: AuthUser,
  characterId: number
): boolean {
  if (user.role === 'gm' || user.isAdmin) return true;
  if (user.campaignId) {
    const scene = getAuthoritativeScene(user.campaignId);
    if (
      scene?.tokens.some(
        (t) => t.characterId === characterId && canUserControlServerToken(user, t)
      )
    ) {
      return true;
    }
  }
  const rows = db
    .prepare(
      'SELECT controlled_by_json FROM tokens WHERE character_id = ? AND controlled_by_json IS NOT NULL'
    )
    .all(characterId) as Array<{ controlled_by_json: string | null }>;
  for (const row of rows) {
    const list = parseControlledByJson(row.controlled_by_json);
    if (list && list.includes(user.id)) return true;
  }
  return false;
}

function handleClientAction(
  client: ConnectedClient,
  msg: Record<string, unknown>
): void {
  const campaignId = client.campaignId;
  const rt = getCampaignRuntime(campaignId);
  const scene = getAuthoritativeScene(campaignId);
  if (!scene) return;
  const user = client.user;
  const isGm = user.role === 'gm';
  const action = msg.action as string;
  const clientReqId = msg.reqId as string | undefined;

  const sendError = (code: string, message: string) => {
    client.ws.send(
      JSON.stringify({
        type: 'sync:error',
        reqId: clientReqId,
        code,
        message,
      })
    );
  };

  if (action === 'sync:hello') {
    const lastSeq = Number(msg.lastSeq ?? 0);
    const sceneId = Number(msg.sceneId ?? 0);
    if (
      sceneId === scene.id &&
      lastSeq > 0 &&
      rt.deltaLog.length > 0 &&
      lastSeq >= rt.deltaLog[0].seq - 1
    ) {
      const missed = rt.deltaLog
        .filter((d) => d.sceneId === scene.id && d.seq > lastSeq)
        .map((d) => ({
          seq: d.seq,
          actorId: d.actorId,
          op: sanitizeDeltaForRole(d.op, user.role),
        }));
      client.ws.send(
        JSON.stringify({
          type: 'sync:catchup',
          seq: rt.currentSeq,
          sceneId: scene.id,
          deltas: missed,
        })
      );
      return;
    }

    client.ws.send(
      JSON.stringify({
        type: 'sync:snapshot',
        seq: rt.currentSeq,
        scene: serializeSceneForRole(scene, user.role),
      })
    );
    return;
  }

  if (action === 'token:move') {
    const id = Number(msg.id);
    const x = msg.x;
    const y = msg.y;
    const dragging = Boolean(msg.dragging);
    if (!isFiniteCoord(x) || !isFiniteCoord(y)) {
      sendError('INVALID_INPUT', 'Invalid token coordinates');
      return;
    }

    const token = scene.tokens.find((t) => t.id === id);
    if (!token) {
      sendError('NOT_FOUND', 'Token not found');
      return;
    }

    if (!canUserControlServerToken(user, token)) {
      sendError('FORBIDDEN', 'You do not have permission to move this token');
      client.ws.send(
        JSON.stringify({
          type: 'sync:reconcile',
          op: {
            type: 'token:move',
            id: token.id,
            x: token.x,
            y: token.y,
            version: token.version,
          },
        })
      );
      return;
    }

    const now = Date.now();
    if (
      token.lockUserId !== undefined &&
      token.lockUserId !== user.id &&
      (token.lockExpiresAt ?? 0) > now
    ) {
      client.ws.send(
        JSON.stringify({
          type: 'sync:reconcile',
          op: {
            type: 'token:move',
            id: token.id,
            x: token.x,
            y: token.y,
            version: token.version,
          },
        })
      );
      return;
    }

    token.x = x;
    token.y = y;
    if (typeof msg.size === 'number' && Number.isFinite(msg.size)) {
      token.size = Math.min(1024, Math.max(6, msg.size));
    }
    if (typeof msg.rotation === 'number' && Number.isFinite(msg.rotation)) {
      token.rotation = msg.rotation;
    }
    if (dragging) {
      token.lockUserId = user.id;
      token.lockExpiresAt = now + 2500;
    } else {
      token.version++;
      token.lockUserId = undefined;
      token.lockExpiresAt = undefined;
    }
    rt.dirtyTokens = true;

    broadcastDelta(
      campaignId,
      {
        type: 'token:move',
        id: token.id,
        x: token.x,
        y: token.y,
        ...(typeof token.size === 'number' ? { size: token.size } : {}),
        ...(typeof token.rotation === 'number' ? { rotation: token.rotation } : {}),
        version: token.version,
      },
      user.id,
      client.ws,
      dragging ? undefined : { reqId: clientReqId, version: token.version }
    );
    return;
  }

  if (action === 'token:color') {
    const id = Number(msg.id);
    const color = typeof msg.color === 'string' ? msg.color.trim().slice(0, 32) : '';
    if (!color) {
      sendError('INVALID_INPUT', 'Invalid token color');
      return;
    }
    const token = scene.tokens.find((t) => t.id === id);
    if (!token) {
      sendError('NOT_FOUND', 'Token not found');
      return;
    }
    if (!canUserControlServerToken(user, token)) {
      sendError('FORBIDDEN', 'You do not have permission to recolor this token');
      return;
    }
    token.color = color;
    token.version++;
    rt.dirtyTokens = true;
    const seq = broadcastDelta(
      campaignId,
      {
        type: 'token:color',
        id: token.id,
        color: token.color,
        version: token.version,
      },
      user.id,
      client.ws
    );
    client.ws.send(
      JSON.stringify({
        type: 'sync:ack',
        reqId: clientReqId,
        seq,
        version: token.version,
      })
    );
    return;
  }

  if (action === 'token:rename') {
    const id = Number(msg.id);
    const label = String(msg.label ?? '').trim().slice(0, 32);
    if (!label) {
      sendError('INVALID_INPUT', 'Token label cannot be empty');
      return;
    }
    const token = scene.tokens.find((t) => t.id === id);
    if (!token) {
      sendError('NOT_FOUND', 'Token not found');
      return;
    }
    if (!canUserControlServerToken(user, token)) {
      sendError('FORBIDDEN', 'You do not have permission to rename this token');
      return;
    }
    token.label = label;
    token.version++;
    rt.dirtyTokens = true;
    const seq = broadcastDelta(
      campaignId,
      {
        type: 'token:rename',
        id: token.id,
        label: token.label,
        version: token.version,
      },
      user.id,
      client.ws
    );
    client.ws.send(
      JSON.stringify({
        type: 'sync:ack',
        reqId: clientReqId,
        seq,
        version: token.version,
      })
    );
    return;
  }

  if (action === 'token:vision') {
    const id = Number(msg.id);
    const rawVision =
      typeof msg.vision === 'string' ? msg.vision.trim().toLowerCase() : 'auto';
    const nextVision =
      rawVision === 'normal' ||
      rawVision === 'low-light' ||
      rawVision === 'darkvision'
        ? rawVision
        : null;
    const token = scene.tokens.find((t) => t.id === id);
    if (!token) {
      sendError('NOT_FOUND', 'Token not found');
      return;
    }
    if (!canUserControlServerToken(user, token)) {
      sendError('FORBIDDEN', 'You do not have permission to edit this token');
      return;
    }
    token.vision = nextVision;
    token.version++;
    rt.dirtyTokens = true;
    const seq = broadcastDelta(
      campaignId,
      {
        type: 'token:vision',
        id: token.id,
        vision: nextVision,
        version: token.version,
      },
      user.id,
      client.ws
    );
    client.ws.send(
      JSON.stringify({
        type: 'sync:ack',
        reqId: clientReqId,
        seq,
        version: token.version,
      })
    );
    return;
  }

  if (action === 'token:avatar') {
    const id = Number(msg.id);
    const avatarUrl =
      typeof msg.avatarUrl === 'string' && msg.avatarUrl.trim()
        ? msg.avatarUrl.trim().slice(0, 500)
        : null;
    const avatarX =
      typeof msg.avatarX === 'number' && Number.isFinite(msg.avatarX)
        ? Math.max(0, Math.min(1, msg.avatarX))
        : undefined;
    const avatarY =
      typeof msg.avatarY === 'number' && Number.isFinite(msg.avatarY)
        ? Math.max(0, Math.min(1, msg.avatarY))
        : undefined;
    const avatarZoom =
      typeof msg.avatarZoom === 'number' && Number.isFinite(msg.avatarZoom)
        ? Math.max(0.5, Math.min(4, msg.avatarZoom))
        : undefined;

    const token = scene.tokens.find((t) => t.id === id);
    if (!token) {
      sendError('NOT_FOUND', 'Token not found');
      return;
    }
    if (!canUserControlServerToken(user, token)) {
      sendError('FORBIDDEN', 'You do not have permission to edit this token');
      return;
    }
    token.avatarUrl = avatarUrl;
    if (avatarX !== undefined) token.avatarX = avatarX;
    if (avatarY !== undefined) token.avatarY = avatarY;
    if (avatarZoom !== undefined) token.avatarZoom = avatarZoom;
    token.version++;
    rt.dirtyTokens = true;
    const seq = broadcastDelta(
      campaignId,
      {
        type: 'token:avatar',
        id: token.id,
        avatarUrl: token.avatarUrl ?? null,
        ...(token.avatarX !== undefined ? { avatarX: token.avatarX } : {}),
        ...(token.avatarY !== undefined ? { avatarY: token.avatarY } : {}),
        ...(token.avatarZoom !== undefined
          ? { avatarZoom: token.avatarZoom }
          : {}),
        version: token.version,
      },
      user.id,
      client.ws
    );
    client.ws.send(
      JSON.stringify({
        type: 'sync:ack',
        reqId: clientReqId,
        seq,
        version: token.version,
      })
    );
    return;
  }

  if (action === 'token:add') {
    const x = msg.x;
    const y = msg.y;
    const color = String(msg.color ?? '#10b981').slice(0, 16);
    const label = String(msg.label ?? 'T').trim().slice(0, 32) || 'T';
    const characterId =
      typeof msg.characterId === 'number' && Number.isFinite(msg.characterId)
        ? msg.characterId
        : null;
    const size =
      typeof msg.size === 'number' && Number.isFinite(msg.size)
        ? Math.min(1024, Math.max(8, msg.size))
        : undefined;
    const avatarUrl =
      typeof msg.avatarUrl === 'string' && msg.avatarUrl.trim()
        ? msg.avatarUrl.trim().slice(0, 500)
        : null;
    const avatarX =
      typeof msg.avatarX === 'number' && Number.isFinite(msg.avatarX)
        ? Math.max(0, Math.min(1, msg.avatarX))
        : undefined;
    const avatarY =
      typeof msg.avatarY === 'number' && Number.isFinite(msg.avatarY)
        ? Math.max(0, Math.min(1, msg.avatarY))
        : undefined;
    const avatarZoom =
      typeof msg.avatarZoom === 'number' && Number.isFinite(msg.avatarZoom)
        ? Math.max(0.5, Math.min(4, msg.avatarZoom))
        : undefined;
    if (!isFiniteCoord(x) || !isFiniteCoord(y)) {
      sendError('INVALID_INPUT', 'Invalid token coordinates');
      return;
    }

    let tokenOwnerId: number | null = isGm ? null : user.id;
    if (isGm && characterId !== null) {
      const charRow = db
        .prepare('SELECT owner_id, category FROM characters WHERE id = ?')
        .get(characterId) as
        | { owner_id: number | null; category: string }
        | undefined;
      if (charRow && charRow.category === 'pc' && charRow.owner_id !== null) {
        tokenOwnerId = charRow.owner_id;
      }
    }

    const ins = db
      .prepare(
        'INSERT INTO tokens (scene_id, owner_id, character_id, x, y, color, label, size, avatar_url, avatar_x, avatar_y, avatar_zoom, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
      )
      .run(
        scene.id,
        tokenOwnerId,
        characterId,
        x,
        y,
        color,
        label,
        size ?? null,
        avatarUrl,
        avatarX ?? null,
        avatarY ?? null,
        avatarZoom ?? null
      );

    const newToken: ServerToken = {
      id: Number(ins.lastInsertRowid),
      ownerId: tokenOwnerId,
      characterId,
      x,
      y,
      color,
      label,
      ...(size ? { size } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(avatarX !== undefined ? { avatarX } : {}),
      ...(avatarY !== undefined ? { avatarY } : {}),
      ...(avatarZoom !== undefined ? { avatarZoom } : {}),
      version: 1,
    };
    scene.tokens.push(newToken);
    broadcastDelta(campaignId, { type: 'token:add', token: newToken }, user.id);
    return;
  }

  if (action === 'token:delete') {
    const id = Number(msg.id);
    const idx = scene.tokens.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const token = scene.tokens[idx];
    if (!canUserControlServerToken(user, token)) {
      sendError('FORBIDDEN', 'Only GMs or the token owner can delete this token');
      return;
    }
    scene.tokens.splice(idx, 1);
    rt.dirtyTokens = true;
    broadcastDelta(campaignId, { type: 'token:delete', id }, user.id);
    return;
  }

  if (action === 'door:toggle') {
    const id = Number(msg.id);
    const wall = scene.walls.find((w) => w.id === id && w.type === 'door');
    if (!wall) return;

    if (wall.secret && !wall.revealed && !isGm) {
      sendError('FORBIDDEN', 'Secret door is not revealed');
      return;
    }

    if (!isGm && !isAllowPlayerDoorsEnabled(campaignId)) {
      sendError('FORBIDDEN', 'Players are not permitted to toggle doors');
      client.ws.send(
        JSON.stringify({
          type: 'sync:reconcile',
          op: {
            type: 'door:toggle',
            id: wall.id,
            open: wall.open,
            version: wall.version,
          },
        })
      );
      return;
    }

    wall.open = !wall.open;
    wall.version++;
    rt.dirtyWalls = true;
    broadcastDelta(
      campaignId,
      {
        type: 'door:toggle',
        id: wall.id,
        open: wall.open,
        version: wall.version,
      },
      user.id
    );
    return;
  }

  if (action === 'paint:sync') {
    const list = msg.paintObjects;
    if (!Array.isArray(list)) return;
    const incoming = list.slice(0, 2000);
    if (!isGm && !user.isAdmin) {
      // Preserve GM-hidden paint objects so players cannot wipe or alter them
      const existingHidden = scene.paintObjects.filter(
        (obj) =>
          typeof obj === 'object' &&
          obj !== null &&
          Boolean((obj as Record<string, unknown>).hiddenFromPlayers)
      );
      const playerVisible = incoming.filter(
        (obj) =>
          typeof obj === 'object' &&
          obj !== null &&
          !Boolean((obj as Record<string, unknown>).hiddenFromPlayers)
      );
      scene.paintObjects = [...existingHidden, ...playerVisible].slice(0, 2000);
    } else {
      scene.paintObjects = incoming;
    }
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'paint:sync', paintObjects: scene.paintObjects },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'token:hidden') {
    if (!isGm) {
      sendError('FORBIDDEN', 'Only GM can hide or reveal tokens');
      return;
    }
    const id = Number(msg.id);
    const hidden = Boolean(msg.hidden);
    const token = scene.tokens.find((t) => t.id === id);
    if (!token) return;
    token.hidden = hidden;
    token.version++;
    rt.dirtyTokens = true;
    rt.currentSeq++;
    scene.version = rt.currentSeq;
    rt.dirtyMeta = true;
    const { lockUserId: _lu, lockExpiresAt: _le, ...cleanToken } = token;
    for (const c of clients) {
      if (
        c.campaignId !== campaignId ||
        c.ws === client.ws ||
        c.ws.readyState !== WebSocket.OPEN
      ) {
        continue;
      }
      const op: SyncDeltaOp =
        c.user.role === 'gm'
          ? { type: 'token:hidden', id: token.id, hidden, version: token.version }
          : hidden
          ? { type: 'token:delete', id: token.id }
          : { type: 'token:add', token: cleanToken };
      c.ws.send(
        JSON.stringify({
          type: 'sync:delta',
          seq: rt.currentSeq,
          sceneId: scene.id,
          actorId: user.id,
          op,
        })
      );
    }
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(
        JSON.stringify({
          type: 'sync:ack',
          seq: rt.currentSeq,
          version: token.version,
        })
      );
    }
    scheduleAuthoritativeFlush(rt);
    return;
  }

  if (action === 'token:control') {
    if (!isGm && !user.isAdmin) {
      sendError('FORBIDDEN', 'Only GM can assign token control');
      return;
    }
    const id = Number(msg.id);
    const token = scene.tokens.find((t) => t.id === id);
    if (!token) {
      sendError('NOT_FOUND', 'Token not found');
      return;
    }
    const controlledBy = normalizeControlledBy(msg.controlledBy);
    if (controlledBy === null) {
      delete token.controlledBy;
    } else {
      token.controlledBy = controlledBy;
    }
    token.version++;
    rt.dirtyTokens = true;
    broadcastDelta(
      campaignId,
      {
        type: 'token:control',
        id: token.id,
        controlledBy,
        version: token.version,
      },
      user.id,
      client.ws,
      { reqId: clientReqId, version: token.version }
    );
    return;
  }

  if (action === 'automations:sync') {
    if (!isGm && !user.isAdmin) {
      sendError('FORBIDDEN', 'Only GM can modify scene automations');
      return;
    }
    const list = msg.automations;
    if (!Array.isArray(list)) return;
    scene.automations = list.slice(0, 500);
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'automations:sync', automations: scene.automations },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'objects:sync') {
    if (!isGm && !user.isAdmin) {
      sendError('FORBIDDEN', 'Only GM can modify map objects');
      return;
    }
    const list = msg.mapObjects;
    if (!Array.isArray(list)) return;
    scene.mapObjects = list.slice(0, 500);
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'objects:sync', mapObjects: scene.mapObjects },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'automation:event') {
    if (typeof msg.payload !== 'object' || msg.payload === null || Array.isArray(msg.payload)) {
      return;
    }
    const payload = msg.payload as Record<string, unknown>;
    const evKind =
      typeof payload.eventKind === 'string'
        ? payload.eventKind
        : typeof payload.kind === 'string'
        ? payload.kind
        : '';
    const ALLOWED_EVENT_KINDS = new Set([
      'vfx',
      'sfx',
      'handout',
      'codex',
      'camera-shake',
      'prompt-check',
    ]);
    if (!ALLOWED_EVENT_KINDS.has(evKind)) {
      return;
    }
    const frame = JSON.stringify({
      type: 'sync:delta',
      seq: 0,
      sceneId: scene.id,
      actorId: user.id,
      op: { type: 'automation:event', payload },
    });
    if (frame.length > 65536) return;
    for (const c of clients) {
      if (
        c.campaignId !== campaignId ||
        c.ws === client.ws ||
        c.ws.readyState !== WebSocket.OPEN
      ) {
        continue;
      }
      c.ws.send(frame);
    }
    return;
  }

  if (action === 'handout:launch') {
    if (!isGm) {
      sendError('FORBIDDEN', 'Only GM can broadcast handout launches');
      return;
    }
    const handoutId = Number(msg.handoutId);
    if (!Number.isFinite(handoutId) || handoutId <= 0) return;
    const x = typeof msg.x === 'number' && Number.isFinite(msg.x) ? msg.x : undefined;
    const y = typeof msg.y === 'number' && Number.isFinite(msg.y) ? msg.y : undefined;
    broadcastDelta(
      campaignId,
      { type: 'handout:launch', handoutId, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'handout:close') {
    if (!isGm) {
      sendError('FORBIDDEN', 'Only GM can broadcast handout closes');
      return;
    }
    const handoutId = Number(msg.handoutId);
    if (!Number.isFinite(handoutId) || handoutId <= 0) return;
    broadcastDelta(
      campaignId,
      { type: 'handout:close', handoutId },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'lights:sync') {
    if (!isGm && !user.isAdmin) {
      sendError('FORBIDDEN', 'Only GM can modify scene lights');
      return;
    }
    const list = msg.lights;
    if (!Array.isArray(list)) return;
    scene.lights = list.slice(0, 500);
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'lights:sync', lights: scene.lights },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'combat:sync') {
    if (!isGm && !user.isAdmin) {
      sendError('FORBIDDEN', 'Only GM can update combat tracker');
      return;
    }
    const c = msg.combat as Partial<ServerCombatState> | undefined;
    if (!c || typeof c !== 'object') return;
    scene.combat = {
      started: Boolean(c.started),
      round: typeof c.round === 'number' && Number.isFinite(c.round) ? Math.max(0, Math.floor(c.round)) : 0,
      activeKey: typeof c.activeKey === 'string' ? c.activeKey : null,
      entries: Array.isArray(c.entries) ? c.entries.slice(0, 200) : [],
    };
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'combat:sync', combat: scene.combat },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'templates:sync') {
    const list = msg.templates;
    if (!Array.isArray(list)) return;
    broadcastDelta(
      campaignId,
      { type: 'templates:sync', templates: list.slice(0, 100) },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'map:ping') {
    const x = Number(msg.x);
    const y = Number(msg.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const color =
      typeof msg.color === 'string' && msg.color.length <= 32
        ? msg.color
        : '#facc15';
    const label =
      typeof msg.label === 'string'
        ? msg.label.slice(0, 32)
        : user.displayName || user.username;
    broadcastDelta(
      campaignId,
      { type: 'map:ping', x, y, color, label },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'lighting:update') {
    if (!isGm) {
      sendError('FORBIDDEN', 'Only GM can change scene ambient lighting');
      return;
    }
    const l = msg.lighting as Partial<ServerSceneState['lighting']> | undefined;
    if (!l) return;
    if (typeof l.enabled === 'boolean') scene.lighting.enabled = l.enabled;
    if (
      l.ambient === 'bright' ||
      l.ambient === 'normal' ||
      l.ambient === 'dim' ||
      l.ambient === 'darkness'
    ) {
      scene.lighting.ambient = l.ambient;
    }
    if (Array.isArray(l.zones)) {
      const validAmbients = new Set(['bright', 'normal', 'dim', 'darkness']);
      scene.lighting.zones = l.zones
        .filter((z): z is NonNullable<ServerSceneState['lighting']['zones']>[number] =>
          Boolean(
            z &&
              typeof z.id === 'number' &&
              (z.shape === 'rect' || z.shape === 'circle') &&
              validAmbients.has(z.ambient) &&
              typeof z.x === 'number' &&
              typeof z.y === 'number' &&
              typeof z.w === 'number' &&
              typeof z.h === 'number'
          )
        )
        .map((z) => ({
          id: z.id,
          name: typeof z.name === 'string' ? z.name.slice(0, 80) : 'Ambient Zone',
          shape: z.shape,
          ambient: z.ambient,
          enabled: z.enabled !== false,
          x: z.x,
          y: z.y,
          w: Math.max(8, z.w),
          h: Math.max(8, z.h),
        }));
    }
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'lighting:update', lighting: { ...scene.lighting } },
      user.id,
      client.ws
    );
    return;
  }

  if (!isGm) {
    sendError('FORBIDDEN', 'GM permission required for this action');
    client.ws.send(
      JSON.stringify({
        type: 'sync:snapshot',
        seq: rt.currentSeq,
        scene: serializeSceneForRole(scene, user.role),
      })
    );
    return;
  }

  if (action === 'wall:add') {
    const x1 = msg.x1;
    const y1 = msg.y1;
    const x2 = msg.x2;
    const y2 = msg.y2;
    const mx = isFiniteCoord(msg.mx) ? msg.mx : null;
    const my = isFiniteCoord(msg.my) ? msg.my : null;
    const wType = msg.wallType === 'door' ? 'door' : 'wall';
    const isSecret = wType === 'door' && Boolean(msg.secret);
    const groupId =
      wType === 'wall' && typeof msg.groupId === 'string' && msg.groupId.trim()
        ? msg.groupId.trim().slice(0, 64)
        : null;
    if (
      !isFiniteCoord(x1) ||
      !isFiniteCoord(y1) ||
      !isFiniteCoord(x2) ||
      !isFiniteCoord(y2)
    ) {
      sendError('INVALID_INPUT', 'Invalid wall coordinates');
      return;
    }

    const ins = db
      .prepare(
        'INSERT INTO walls (scene_id, type, x1, y1, x2, y2, mx, my, group_id, open, secret, revealed, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 1)'
      )
      .run(scene.id, wType, x1, y1, x2, y2, mx, my, groupId, isSecret ? 1 : 0);

    const newWall: ServerWall = {
      id: Number(ins.lastInsertRowid),
      type: wType,
      x1,
      y1,
      x2,
      y2,
      mx,
      my,
      groupId,
      open: false,
      secret: isSecret,
      revealed: false,
      version: 1,
    };
    scene.walls.push(newWall);
    broadcastDelta(campaignId, { type: 'wall:add', wall: newWall }, user.id);
    return;
  }

  if (action === 'wall:add-many') {
    const rawList = Array.isArray(msg.walls) ? msg.walls.slice(0, 200) : [];
    if (rawList.length === 0) return;

    const created: ServerWall[] = [];
    const ins = db.prepare(
      'INSERT INTO walls (scene_id, type, x1, y1, x2, y2, mx, my, group_id, open, secret, revealed, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 1)'
    );
    db.exec('BEGIN');
    try {
      for (const item of rawList) {
        const rec = (item ?? {}) as Record<string, unknown>;
        const x1 = rec.x1;
        const y1 = rec.y1;
        const x2 = rec.x2;
        const y2 = rec.y2;
        if (
          !isFiniteCoord(x1) ||
          !isFiniteCoord(y1) ||
          !isFiniteCoord(x2) ||
          !isFiniteCoord(y2)
        ) {
          continue;
        }
        const mx = isFiniteCoord(rec.mx) ? rec.mx : null;
        const my = isFiniteCoord(rec.my) ? rec.my : null;
        const wType = rec.wallType === 'door' ? 'door' : 'wall';
        const isSecret = wType === 'door' && Boolean(rec.secret);
        const groupId =
          wType === 'wall' &&
          typeof rec.groupId === 'string' &&
          rec.groupId.trim()
            ? rec.groupId.trim().slice(0, 64)
            : null;
        const res = ins.run(
          scene.id,
          wType,
          x1,
          y1,
          x2,
          y2,
          mx,
          my,
          groupId,
          isSecret ? 1 : 0
        );
        const w: ServerWall = {
          id: Number(res.lastInsertRowid),
          type: wType,
          x1,
          y1,
          x2,
          y2,
          mx,
          my,
          groupId,
          open: false,
          secret: isSecret,
          revealed: false,
          version: 1,
        };
        scene.walls.push(w);
        created.push(w);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.warn('wall:add-many failed:', err);
      return;
    }

    if (created.length > 0) {
      broadcastDelta(campaignId, { type: 'wall:add-many', walls: created }, user.id);
    }
    return;
  }

  if (action === 'wall:delete') {
    const id = Number(msg.id);
    const idx = scene.walls.findIndex((w) => w.id === id);
    if (idx === -1) return;
    scene.walls.splice(idx, 1);
    rt.dirtyWalls = true;
    broadcastDelta(campaignId, { type: 'wall:delete', id }, user.id);
    return;
  }

  if (action === 'wall:delete-many') {
    const rawIds = Array.isArray(msg.ids) ? msg.ids : [];
    const idSet = new Set(
      rawIds.map((v) => Number(v)).filter((n) => Number.isFinite(n))
    );
    if (idSet.size === 0) return;
    const removed: number[] = [];
    for (let i = scene.walls.length - 1; i >= 0; i--) {
      if (idSet.has(scene.walls[i].id)) {
        removed.push(scene.walls[i].id);
        scene.walls.splice(i, 1);
      }
    }
    if (removed.length > 0) {
      rt.dirtyWalls = true;
      broadcastDelta(
        campaignId,
        { type: 'wall:delete-many', ids: removed },
        user.id
      );
    }
    return;
  }

  if (action === 'wall:update') {
    const id = Number(msg.id);
    const wall = scene.walls.find((w) => w.id === id);
    if (!wall) return;
    if (
      !isFiniteCoord(msg.x1) ||
      !isFiniteCoord(msg.y1) ||
      !isFiniteCoord(msg.x2) ||
      !isFiniteCoord(msg.y2)
    ) {
      sendError('INVALID_INPUT', 'Invalid wall coordinates');
      return;
    }
    wall.x1 = msg.x1;
    wall.y1 = msg.y1;
    wall.x2 = msg.x2;
    wall.y2 = msg.y2;
    if ('mx' in msg) {
      wall.mx = isFiniteCoord(msg.mx) ? msg.mx : null;
    }
    if ('my' in msg) {
      wall.my = isFiniteCoord(msg.my) ? msg.my : null;
    }
    if ('groupId' in msg) {
      wall.groupId =
        wall.type === 'wall' &&
        typeof msg.groupId === 'string' &&
        msg.groupId.trim()
          ? msg.groupId.trim().slice(0, 64)
          : null;
    }
    if (typeof msg.revealed === 'boolean') {
      wall.revealed = msg.revealed;
    }
    if (typeof msg.open === 'boolean') {
      wall.open = msg.open;
    }
    wall.version++;
    rt.dirtyWalls = true;
    broadcastDelta(campaignId, { type: 'wall:update', wall: { ...wall } }, user.id, client.ws);
    return;
  }

  if (action === 'wall:update-many') {
    const rawList = Array.isArray(msg.walls) ? msg.walls.slice(0, 500) : [];
    if (rawList.length === 0) return;
    const updated: ServerWall[] = [];
    for (const item of rawList) {
      const rec = (item ?? {}) as Record<string, unknown>;
      const id = Number(rec.id);
      const wall = scene.walls.find((w) => w.id === id);
      if (!wall) continue;
      if (
        !isFiniteCoord(rec.x1) ||
        !isFiniteCoord(rec.y1) ||
        !isFiniteCoord(rec.x2) ||
        !isFiniteCoord(rec.y2)
      ) {
        continue;
      }
      wall.x1 = rec.x1;
      wall.y1 = rec.y1;
      wall.x2 = rec.x2;
      wall.y2 = rec.y2;
      if ('mx' in rec) {
        wall.mx = isFiniteCoord(rec.mx) ? rec.mx : null;
      }
      if ('my' in rec) {
        wall.my = isFiniteCoord(rec.my) ? rec.my : null;
      }
      if ('groupId' in rec) {
        wall.groupId =
          wall.type === 'wall' &&
          typeof rec.groupId === 'string' &&
          rec.groupId.trim()
            ? rec.groupId.trim().slice(0, 64)
            : null;
      }
      if (typeof rec.revealed === 'boolean') {
        wall.revealed = rec.revealed;
      }
      if (typeof rec.open === 'boolean') {
        wall.open = rec.open;
      }
      wall.version++;
      updated.push({ ...wall });
    }
    if (updated.length > 0) {
      rt.dirtyWalls = true;
      broadcastDelta(
        campaignId,
        { type: 'wall:update-many', walls: updated },
        user.id,
        client.ws
      );
    }
    return;
  }

  if (action === 'wall:clear') {
    scene.walls.length = 0;
    rt.dirtyWalls = true;
    recordAuditLog({
      userId: user.id,
      username: user.username,
      action: 'wall:clear',
      targetType: 'scene',
      targetId: scene.id,
    });
    broadcastDelta(campaignId, { type: 'wall:clear' }, user.id);
    return;
  }

  if (action === 'grid:update') {
    const g = msg.grid as Partial<ServerSceneState['grid']> | undefined;
    if (!g) return;
    if (typeof g.size === 'number' && g.size >= 16 && g.size <= 256) {
      scene.grid.size = g.size;
    }
    if (isFiniteCoord(g.offsetX)) scene.grid.offsetX = g.offsetX;
    if (isFiniteCoord(g.offsetY)) scene.grid.offsetY = g.offsetY;
    if (typeof g.visible === 'boolean') scene.grid.visible = g.visible;
    if (typeof g.color === 'string') scene.grid.color = g.color;
    if (typeof g.opacity === 'number' && Number.isFinite(g.opacity)) {
      scene.grid.opacity = Math.min(1, Math.max(0, g.opacity));
    }
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'grid:update', grid: { ...scene.grid } },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'fog:update') {
    const f = msg.fog as Partial<ServerSceneState['fog']> | undefined;
    if (!f) return;
    if (typeof f.enabled === 'boolean') scene.fog.enabled = f.enabled;
    if (typeof f.peek === 'boolean') scene.fog.peek = f.peek;
    if (
      typeof f.brushSize === 'number' &&
      f.brushSize >= 10 &&
      f.brushSize <= 500
    ) {
      scene.fog.brushSize = f.brushSize;
    }
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'fog:update', fog: { ...scene.fog } },
      user.id,
      client.ws
    );
    return;
  }

  if (action === 'los:update') {
    const l = msg.los as Partial<ServerSceneState['los']> | undefined;
    if (!l) return;
    if (typeof l.enabled === 'boolean') scene.los.enabled = l.enabled;
    if (typeof l.peek === 'boolean') scene.los.peek = l.peek;
    if (typeof l.wallSnap === 'boolean') scene.los.wallSnap = l.wallSnap;
    rt.dirtyMeta = true;
    broadcastDelta(
      campaignId,
      { type: 'los:update', los: { ...scene.los } },
      user.id,
      client.ws
    );
    return;
  }
}

export function disconnectUserSockets(
  userId: number,
  campaignId?: number,
  sessionToken?: string
): void {
  for (const client of Array.from(clients)) {
    if (client.user.id !== userId) continue;
    if (campaignId !== undefined && client.campaignId !== campaignId) continue;
    if (sessionToken !== undefined && client.sessionToken !== sessionToken) continue;
    try {
      client.ws.close(4001, 'Session updated');
    } catch {
      client.ws.terminate();
    }
    clients.delete(client);
  }
}

function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function attachRealtimeServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request: IncomingMessage, socket, head) => {
    const url = request.url ?? '';
    if (!url.startsWith('/api/ws')) {
      socket.destroy();
      return;
    }

    // Validate Origin header on WebSocket upgrade to prevent CSWSH
    const originHeader = request.headers.origin;
    const hostHeader = request.headers.host;
    if (originHeader && hostHeader) {
      try {
        const originUrl = new URL(originHeader);
        const expectedHost = new URL(`http://${hostHeader}`).hostname
          .replace(/^\[|\]$/g, '')
          .toLowerCase();
        const originHost = originUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        const sameHost =
          originHost === expectedHost ||
          (isLoopbackHost(originHost) && isLoopbackHost(expectedHost));
        if (!sameHost) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const user = getSessionUser(request);
    if (!user || !user.isActive) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    if (user.campaignId === null || user.membershipStatus !== 'active') {
      // Fallback: resolve active campaign membership (or default campaign for admin) if session campaign_id was cleared
      const fallbackCamp = user.isAdmin
        ? (db
            .prepare(
              `SELECT id AS campaignId, 'gm' AS role
               FROM campaigns
               ORDER BY CASE WHEN name = 'White Plume Mountain' THEN 0 ELSE 1 END, id ASC
               LIMIT 1`
            )
            .get() as { campaignId: number; role: UserRole } | undefined)
        : (db
            .prepare(
              `SELECT campaign_id AS campaignId, role
               FROM campaign_members
               WHERE user_id = ? AND status = 'active'
               ORDER BY campaign_id DESC
               LIMIT 1`
            )
            .get(user.id) as { campaignId: number; role: UserRole } | undefined);

      if (!fallbackCamp) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      user.campaignId = fallbackCamp.campaignId;
      user.role = user.isAdmin ? 'gm' : fallbackCamp.role;
      user.membershipStatus = 'active';
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, user);
    });
  });

  wss.on(
    'connection',
    (ws: WebSocket, req: IncomingMessage, user: AuthUser) => {
      const cookies = parseCookies(req.headers.cookie);
      const client: ConnectedClient = {
        ws,
        user,
        campaignId: user.campaignId!,
        sessionToken: cookies.vtt_session ?? null,
        msgTimestamps: [],
        isAlive: true,
      };
      clients.add(client);

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('message', (raw) => {
        const now = Date.now();
        client.msgTimestamps = client.msgTimestamps.filter(
          (t) => t > now - 1000
        );
        if (client.msgTimestamps.length >= 120) {
          ws.send(
            JSON.stringify({
              type: 'sync:error',
              code: 'RATE_LIMIT',
              message: 'WebSocket action rate limit exceeded',
            })
          );
          return;
        }
        client.msgTimestamps.push(now);

        try {
          const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
          handleClientAction(client, parsed);
        } catch {
          // Ignore malformed JSON frames
        }
      });

      ws.on('close', () => {
        clients.delete(client);
      });
    }
  );

  const interval = setInterval(() => {
    for (const client of clients) {
      if (!client.isAlive) {
        client.ws.terminate();
        clients.delete(client);
        continue;
      }
      client.isAlive = false;
      client.ws.ping();
    }
  }, 25000);

  wss.on('close', () => {
    clearInterval(interval);
  });

  return wss;
}
