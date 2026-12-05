import { handleIncomingAutomationEvent } from './automations/automationEngine';
import { applySceneData, reloadSceneLayerBlob } from './persistence';
import { draw, invalidateLosCache } from './renderer';
import { normalizeLoadedWallGroups } from './wallTools';
import {
  activeDrags,
  automations,
  fog,
  grid,
  lighting,
  lights,
  los,
  paintObjects,
  rulesConfig,
  runtime,
  tokens,
  walls,
} from './state';
import type {
  AmbientLightLevel,
  ChatMessage,
  DiagonalRuleMode,
  LightSource,
  PaintObject,
  SceneAutomation,
  SceneData,
  Token,
  TokenVisionSetting,
  WallSegment,
} from './types';

export type SyncConnectionState = 'disconnected' | 'connecting' | 'connected';

interface SyncCallbacks {
  onUiSync: () => void;
  onChatMessage?: (msg: ChatMessage) => void;
  onChatCleared?: () => void;
  onCodexUpdated?: () => void;
  onHandoutsUpdated?: () => void;
  onAutomationAssetsUpdated?: () => void;
  onHandoutLaunched?: (handoutId: number, x?: number, y?: number) => void;
  onHandoutClosed?: (handoutId: number) => void;
  onRulesChanged?: () => void;
  onCharactersChanged?: () => void;
  onStatusChange?: (status: SyncConnectionState) => void;
}

let ws: WebSocket | null = null;
let lastSeq = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let shouldConnect = false;
let callbacks: SyncCallbacks = { onUiSync: () => {} };
const outboundQueue: string[] = [];

export function initRealtimeSync(cb: SyncCallbacks): void {
  callbacks = cb;
}

function sendHelloIfOpen(socket: WebSocket): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify({
      action: 'sync:hello',
      sceneId: runtime.activeSceneId ?? 0,
      lastSeq,
    })
  );
}

export function connectRealtimeSync(forceReconnect = false): void {
  shouldConnect = true;
  if (forceReconnect && ws) {
    try {
      ws.close();
    } catch {
      // ignore close errors
    }
    ws = null;
  }

  if (ws) {
    if (ws.readyState === WebSocket.OPEN) {
      callbacks.onStatusChange?.('connected');
      sendHelloIfOpen(ws);
      return;
    }
    if (ws.readyState === WebSocket.CONNECTING) {
      return;
    }
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  callbacks.onStatusChange?.('connecting');
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Use same-origin proxy first; if on Vite dev port 5173 and proxy fails, alternate with direct port 3001
  const useDirectFallback =
    window.location.port === '5173' && reconnectAttempts % 2 === 1;
  const wsHost = useDirectFallback
    ? `${window.location.hostname}:3001`
    : window.location.host;
  const socket = new WebSocket(`${proto}//${wsHost}/api/ws`);
  ws = socket;

  socket.addEventListener('open', () => {
    reconnectAttempts = 0;
    callbacks.onStatusChange?.('connected');

    // Request delta catch-up or full snapshot
    sendHelloIfOpen(socket);

    // Flush queued outbound mutations
    while (outboundQueue.length > 0 && socket.readyState === WebSocket.OPEN) {
      socket.send(outboundQueue.shift()!);
    }
  });

  socket.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      handleServerMessage(msg);
    } catch (err) {
      console.warn('Invalid sync frame:', err);
    }
  });

  socket.addEventListener('close', () => {
    if (ws === socket) {
      ws = null;
    }
    callbacks.onStatusChange?.('disconnected');
    if (shouldConnect && runtime.currentUser) {
      const delay = Math.min(4000, 400 * Math.pow(1.5, reconnectAttempts++));
      reconnectTimer = setTimeout(() => {
        connectRealtimeSync();
      }, delay);
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (shouldConnect && runtime.currentUser) {
      reconnectAttempts = 0;
      connectRealtimeSync();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      shouldConnect &&
      runtime.currentUser
    ) {
      connectRealtimeSync();
    }
  });
}

export function disconnectRealtimeSync(): void {
  shouldConnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
  callbacks.onStatusChange?.('disconnected');
}

export function sendSyncAction(
  payload: Record<string, unknown>,
  queueIfOffline = true
): void {
  const frame = JSON.stringify(payload);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(frame);
  } else if (queueIfOffline) {
    if (outboundQueue.length < 100) {
      outboundQueue.push(frame);
    }
  }
}

let lastDragSendTime = 0;
export function sendTokenMoveDelta(
  id: number,
  x: number,
  y: number,
  dragging: boolean
): void {
  const now = performance.now();
  if (dragging && now - lastDragSendTime < 33) {
    return;
  }
  lastDragSendTime = now;
  sendSyncAction(
    {
      action: 'token:move',
      id,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      dragging,
    },
    !dragging
  );
}

function applyDeltaOp(op: Record<string, unknown>, actorId?: number): void {
  const type = op.type as string;

  if (type === 'token:move') {
    const id = Number(op.id);
    // Ignore remote move updates for a token we are actively dragging locally
    for (const drag of activeDrags.values()) {
      if (drag.token.id === id) return;
    }
    const token = tokens.find((t) => t.id === id);
    if (token) {
      token.x = Number(op.x);
      token.y = Number(op.y);
      const sizeChanged = typeof op.size === 'number' && op.size !== token.size;
      if (typeof op.size === 'number') token.size = op.size;
      token.version = Number(op.version ?? token.version ?? 1);
      invalidateLosCache();
      if (sizeChanged) callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:color') {
    const id = Number(op.id);
    const token = tokens.find((t) => t.id === id);
    if (token && typeof op.color === 'string') {
      token.color = op.color;
      token.version = Number(op.version ?? token.version ?? 1);
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:rename') {
    const id = Number(op.id);
    const token = tokens.find((t) => t.id === id);
    if (token && typeof op.label === 'string') {
      token.label = op.label;
      token.version = Number(op.version ?? token.version ?? 1);
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:vision') {
    const id = Number(op.id);
    const token = tokens.find((t) => t.id === id);
    if (token) {
      token.vision =
        typeof op.vision === 'string'
          ? (op.vision as TokenVisionSetting)
          : null;
      token.version = Number(op.version ?? token.version ?? 1);
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:hidden') {
    const id = Number(op.id);
    const token = tokens.find((t) => t.id === id);
    if (token) {
      token.hidden = Boolean(op.hidden);
      token.version = Number(op.version ?? token.version ?? 1);
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:control') {
    const id = Number(op.id);
    const token = tokens.find((t) => t.id === id);
    if (token) {
      if (Array.isArray(op.controlledBy)) {
        token.controlledBy = op.controlledBy
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n > 0);
      } else {
        delete token.controlledBy;
      }
      token.version = Number(op.version ?? token.version ?? 1);
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:avatar') {
    const id = Number(op.id);
    const token = tokens.find((t) => t.id === id);
    if (token) {
      token.avatarUrl = typeof op.avatarUrl === 'string' ? op.avatarUrl : null;
      if (typeof op.avatarX === 'number') token.avatarX = op.avatarX;
      if (typeof op.avatarY === 'number') token.avatarY = op.avatarY;
      if (typeof op.avatarZoom === 'number') token.avatarZoom = op.avatarZoom;
      token.version = Number(op.version ?? token.version ?? 1);
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:add') {
    const incoming = op.token as Token;
    if (!tokens.some((t) => t.id === incoming.id)) {
      tokens.push(incoming);
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'token:delete') {
    const id = Number(op.id);
    const idx = tokens.findIndex((t) => t.id === id);
    if (idx !== -1) {
      tokens.splice(idx, 1);
      if (runtime.selectedTokenId === id) runtime.selectedTokenId = null;
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:add') {
    const incoming = op.wall as WallSegment;
    if (!walls.some((w) => w.id === incoming.id)) {
      walls.push(incoming);
      normalizeLoadedWallGroups(walls);
      invalidateLosCache();
      if (runtime.selectedWallId !== null) callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:add-many') {
    const incomingList = (op.walls ?? []) as WallSegment[];
    let added = false;
    for (const incoming of incomingList) {
      if (!walls.some((w) => w.id === incoming.id)) {
        walls.push(incoming);
        added = true;
      }
    }
    if (added) {
      normalizeLoadedWallGroups(walls);
      invalidateLosCache();
      if (runtime.selectedWallId !== null) callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:update') {
    const incoming = op.wall as WallSegment;
    const w = walls.find((seg) => seg.id === incoming.id);
    if (w) {
      w.x1 = incoming.x1;
      w.y1 = incoming.y1;
      w.x2 = incoming.x2;
      w.y2 = incoming.y2;
      w.mx = incoming.mx ?? null;
      w.my = incoming.my ?? null;
      w.groupId = w.type === 'door' ? null : incoming.groupId ?? null;
      w.open = incoming.open;
      w.secret = incoming.secret;
      w.revealed = incoming.revealed;
      w.version = incoming.version;
      invalidateLosCache();
      if (runtime.selectedWallId !== null) callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:update-many') {
    const incomingList = (op.walls ?? []) as WallSegment[];
    let changed = false;
    for (const incoming of incomingList) {
      const w = walls.find((seg) => seg.id === incoming.id);
      if (w) {
        w.x1 = incoming.x1;
        w.y1 = incoming.y1;
        w.x2 = incoming.x2;
        w.y2 = incoming.y2;
        w.mx = incoming.mx ?? null;
        w.my = incoming.my ?? null;
        w.groupId = w.type === 'door' ? null : incoming.groupId ?? null;
        w.open = incoming.open;
        w.secret = incoming.secret;
        w.revealed = incoming.revealed;
        w.version = incoming.version;
        changed = true;
      }
    }
    if (changed) {
      invalidateLosCache();
      if (runtime.selectedWallId !== null) callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:delete') {
    const id = Number(op.id);
    const idx = walls.findIndex((w) => w.id === id);
    if (idx !== -1) {
      walls.splice(idx, 1);
      if (runtime.selectedWallId === id) runtime.selectedWallId = null;
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:delete-many') {
    const ids = new Set(
      ((op.ids ?? []) as number[]).map((n) => Number(n))
    );
    let removed = false;
    for (let i = walls.length - 1; i >= 0; i--) {
      if (ids.has(walls[i].id)) {
        if (runtime.selectedWallId === walls[i].id) {
          runtime.selectedWallId = null;
        }
        walls.splice(i, 1);
        removed = true;
      }
    }
    if (removed) {
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'wall:clear') {
    walls.length = 0;
    runtime.selectedWallId = null;
    invalidateLosCache();
    callbacks.onUiSync();
    draw();
    return;
  }

  if (type === 'paint:sync') {
    const incoming = op.paintObjects as PaintObject[];
    if (Array.isArray(incoming)) {
      paintObjects.length = 0;
      paintObjects.push(...incoming);
      draw();
    }
    return;
  }

  if (type === 'automations:sync') {
    const incoming = op.automations as SceneAutomation[];
    if (Array.isArray(incoming)) {
      automations.length = 0;
      automations.push(...incoming);
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'automation:event') {
    const payload = (op.payload ?? {}) as Record<string, unknown>;
    handleIncomingAutomationEvent(payload);
    return;
  }

  if (type === 'lights:sync') {
    const incoming = op.lights as LightSource[];
    if (Array.isArray(incoming)) {
      lights.length = 0;
      lights.push(...incoming);
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'lighting:update') {
    const l = op.lighting as
      | { enabled?: boolean; ambient?: AmbientLightLevel }
      | undefined;
    if (l) {
      if (typeof l.enabled === 'boolean') lighting.enabled = l.enabled;
      if (l.ambient) lighting.ambient = l.ambient;
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'door:toggle') {
    const id = Number(op.id);
    const door = walls.find((w) => w.id === id);
    if (door) {
      door.open = Boolean(op.open);
      door.version = Number(op.version ?? door.version ?? 1);
      invalidateLosCache();
      draw();
    }
    return;
  }

  if (type === 'grid:update') {
    const g = op.grid as Partial<typeof grid> | undefined;
    if (g) {
      Object.assign(grid, g);
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'fog:update') {
    const f = op.fog as Partial<typeof fog> | undefined;
    if (f) {
      if (typeof f.enabled === 'boolean') fog.enabled = f.enabled;
      if (typeof f.peek === 'boolean') fog.peek = f.peek;
      if (typeof f.brushSize === 'number') fog.brushSize = f.brushSize;
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'los:update') {
    const l = op.los as Partial<typeof los> | undefined;
    if (l) {
      if (typeof l.enabled === 'boolean') los.enabled = l.enabled;
      if (typeof l.peek === 'boolean') los.peek = l.peek;
      if (typeof l.wallSnap === 'boolean') los.wallSnap = l.wallSnap;
      invalidateLosCache();
      callbacks.onUiSync();
      draw();
    }
    return;
  }

  if (type === 'blob:updated') {
    const layer = op.layer as 'map' | 'fog' | 'paint';
    if (
      (layer === 'fog' || layer === 'paint') &&
      actorId !== undefined &&
      runtime.currentUser?.id === actorId
    ) {
      return;
    }
    void reloadSceneLayerBlob(layer);
    return;
  }

  if (type === 'rule:updated') {
    const key = String(op.key);
    const val = (op.value ?? {}) as Record<string, unknown>;
    if (key === 'diagonal_rule' && val.mode) {
      rulesConfig.diagonalRule = val.mode as DiagonalRuleMode;
    } else if (key === 'feet_per_square' && val.feet) {
      rulesConfig.feetPerSquare = Number(val.feet) || 5;
    } else if (key === 'allow_player_doors' && val.enabled !== undefined) {
      rulesConfig.allowPlayerDoors = Boolean(val.enabled);
    }
    callbacks.onRulesChanged?.();
    draw();
    return;
  }

  if (type === 'chat:message') {
    const msg = op.message as ChatMessage;
    callbacks.onChatMessage?.(msg);
    return;
  }

  if (type === 'chat:cleared') {
    callbacks.onChatCleared?.();
    return;
  }

  if (type === 'codex:updated') {
    callbacks.onCodexUpdated?.();
    return;
  }

  if (type === 'handout:updated') {
    callbacks.onHandoutsUpdated?.();
    return;
  }

  if (type === 'automation-assets:updated') {
    callbacks.onAutomationAssetsUpdated?.();
    return;
  }

  if (type === 'handout:launch') {
    const handoutId = Number(op.handoutId);
    const x = typeof op.x === 'number' ? op.x : undefined;
    const y = typeof op.y === 'number' ? op.y : undefined;
    if (Number.isFinite(handoutId) && handoutId > 0) {
      callbacks.onHandoutLaunched?.(handoutId, x, y);
    }
    return;
  }

  if (type === 'handout:close') {
    const handoutId = Number(op.handoutId);
    if (Number.isFinite(handoutId) && handoutId > 0) {
      callbacks.onHandoutClosed?.(handoutId);
    }
  }
}

function handleServerMessage(msg: Record<string, unknown>): void {
  const type = msg.type as string;

  if (type === 'sync:snapshot') {
    lastSeq = Number(msg.seq ?? lastSeq);
    const scene = msg.scene as SceneData;
    void applySceneData(scene, callbacks.onUiSync, true);
    return;
  }

  if (type === 'sync:catchup') {
    lastSeq = Number(msg.seq ?? lastSeq);
    const deltas = (msg.deltas ?? []) as Array<{
      seq: number;
      actorId?: number;
      op: Record<string, unknown>;
    }>;
    for (const d of deltas) {
      applyDeltaOp(d.op, d.actorId);
      lastSeq = Math.max(lastSeq, d.seq);
    }
    return;
  }

  if (type === 'sync:delta') {
    const seq = Number(msg.seq ?? 0);
    if (seq > 0) lastSeq = seq;
    const actorId =
      typeof msg.actorId === 'number' ? msg.actorId : undefined;
    const op = msg.op as Record<string, unknown>;
    if (op) applyDeltaOp(op, actorId);
    return;
  }

  if (type === 'sync:reconcile') {
    // Authoritative conflict resolution: force-apply server state even if dragging
    activeDrags.clear();
    const op = msg.op as Record<string, unknown>;
    if (op) applyDeltaOp(op);
    return;
  }

  if (type === 'sync:ack') {
    const seq = Number(msg.seq ?? 0);
    if (seq > lastSeq) lastSeq = seq;
    return;
  }

  if (type === 'character:changed') {
    callbacks.onCharactersChanged?.();
  }
}
