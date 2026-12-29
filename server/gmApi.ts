import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import {
  db,
  deleteBlobIfUnreferenced,
  ensureCampaignDefaultScene,
  recordAuditLog,
  seedCampaignDefaults,
} from './db.js';
import { pf1eDb } from './pf1eDb.js';
import {
  deleteBlobFile,
  resolveBlobFilePath,
  streamProtectedBlobFile,
  writeBlobFile,
} from './blobStore.js';
import { parseHeroLabBuffer } from './heroLabParser.js';
import { parseBestiaryToCharacter } from './bestiaryParser.js';
import {
  broadcastDelta,
  broadcastGlobalEvent,
  broadcastSnapshotToAll,
  broadcastTokenHidden,
  flushAuthoritativeStateNow,
  getAuthoritativeScene,
  getCampaignEvents,
  loadSceneFromDb,
  markBlobUpdated,
  markCampaignSceneDirty,
  type ServerCombatEntry,
  type ServerCombatState,
  type ServerSceneState,
  type ServerToken,
  type ServerWall,
} from './gameState.js';
import {
  sendProtectedBinary,
  validateImageMagicBytes,
  validateMapMediaMagicBytes,
} from './security.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const GM_TOKEN_FILE = path.join(DATA_DIR, 'gm-api.token');

function loadOrCreateGmToken(): string {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const envToken = process.env.VTT_GM_TOKEN?.trim();
  if (envToken && envToken.length >= 16) {
    return envToken;
  }
  if (fs.existsSync(GM_TOKEN_FILE)) {
    const existing = fs.readFileSync(GM_TOKEN_FILE, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(GM_TOKEN_FILE, `${generated}\n`, { mode: 0o600 });
  return generated;
}

const GM_API_TOKEN = loadOrCreateGmToken();

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr === 'localhost'
  );
}

function timingSafeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireLocalGmToken(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    res.status(403).json({ error: 'GM API is restricted to localhost' });
    return;
  }
  const headerToken =
    (typeof req.headers['x-gm-token'] === 'string'
      ? req.headers['x-gm-token'].trim()
      : '') ||
    (typeof req.headers.authorization === 'string' &&
    req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '');
  if (!headerToken || !timingSafeTokenEqual(headerToken, GM_API_TOKEN)) {
    res.status(401).json({ error: 'Invalid or missing X-GM-Token' });
    return;
  }
  next();
}

function getDefaultGmUser(): { id: number; username: string; displayName: string } {
  const row = db
    .prepare(
      `SELECT id, username, display_name AS displayName
       FROM users WHERE is_active = 1 AND (is_admin = 1 OR role = 'gm')
       ORDER BY is_admin DESC, id ASC LIMIT 1`
    )
    .get() as { id: number; username: string; displayName: string } | undefined;
  return row ?? { id: 1, username: 'gm', displayName: 'GM' };
}

function resolveCampaignId(req: Request): number | null {
  const qId = req.query.campaignId ?? (req.body as Record<string, unknown> | undefined)?.campaignId;
  if (qId !== undefined && qId !== null && String(qId).trim() !== '') {
    const num = Number(qId);
    if (Number.isFinite(num) && num > 0) {
      const exists = db
        .prepare('SELECT id FROM campaigns WHERE id = ?')
        .get(num) as { id: number } | undefined;
      return exists ? exists.id : null;
    }
  }
  const qName =
    (typeof req.query.campaign === 'string' ? req.query.campaign.trim() : '') ||
    (typeof (req.body as Record<string, unknown> | undefined)?.campaign === 'string'
      ? String((req.body as Record<string, unknown>).campaign).trim()
      : '');
  if (qName) {
    const byName = db
      .prepare('SELECT id FROM campaigns WHERE LOWER(name) = LOWER(?) LIMIT 1')
      .get(qName) as { id: number } | undefined;
    if (byName) return byName.id;
  }
  const km = db
    .prepare("SELECT id FROM campaigns WHERE LOWER(name) = 'kingmaker' LIMIT 1")
    .get() as { id: number } | undefined;
  if (km) return km.id;
  const first = db
    .prepare('SELECT id FROM campaigns ORDER BY id ASC LIMIT 1')
    .get() as { id: number } | undefined;
  return first ? first.id : null;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function gridToWorldTokenCenter(
  grid: ServerSceneState['grid'],
  col: number,
  row: number,
  squares = 1
): { x: number; y: number } {
  const sq = Math.max(1, squares);
  return {
    x: (col + sq / 2) * grid.size + grid.offsetX,
    y: (row + sq / 2) * grid.size + grid.offsetY,
  };
}

function worldToGridToken(
  grid: ServerSceneState['grid'],
  x: number,
  y: number,
  size?: number
): { col: number; row: number; squares: number } {
  const r = size ?? Math.round(grid.size * 0.42);
  const squares = Math.max(1, Math.round((r * 2) / grid.size));
  const col = Math.floor((x - grid.offsetX) / grid.size - (squares - 1) / 2 + 1e-6);
  const row = Math.floor((y - grid.offsetY) / grid.size - (squares - 1) / 2 + 1e-6);
  return { col, row, squares };
}

function gridVertexToWorld(
  grid: ServerSceneState['grid'],
  c: number,
  r: number
): { x: number; y: number } {
  return {
    x: c * grid.size + grid.offsetX,
    y: r * grid.size + grid.offsetY,
  };
}

function worldToGridVertex(
  grid: ServerSceneState['grid'],
  x: number,
  y: number
): { c: number; r: number } {
  return {
    c: Number(((x - grid.offsetX) / grid.size).toFixed(3)),
    r: Number(((y - grid.offsetY) / grid.size).toFixed(3)),
  };
}

function resolveTargetScene(
  campaignId: number,
  sceneIdParam?: string
): { scene: ServerSceneState; isActive: boolean } | null {
  if (!sceneIdParam || sceneIdParam === 'active') {
    const active = getAuthoritativeScene(campaignId);
    return active ? { scene: active, isActive: true } : null;
  }
  const id = Number(sceneIdParam);
  if (!Number.isFinite(id) || id <= 0) return null;
  const active = getAuthoritativeScene(campaignId);
  if (active && active.id === id) {
    return { scene: active, isActive: true };
  }
  const row = db
    .prepare('SELECT id FROM scenes WHERE id = ? AND campaign_id = ?')
    .get(id, campaignId) as { id: number } | undefined;
  if (!row) return null;
  // Activate or load directly: for consistency with authoritative runtime, load active only if active;
  // for non-active scenes, temporarily switch runtime to load? No—never disturb activeScene unexpectedly.
  // Instead, require scene to be active OR activate explicitly, except for binary map/fog endpoints.
  return null;
}

function annotateSceneForGm(scene: ServerSceneState) {
  const g = scene.grid;
  const tokens = scene.tokens.map((t) => {
    const { lockUserId: _lu, lockExpiresAt: _le, ...rest } = t;
    const cell = worldToGridToken(g, t.x, t.y, t.size);
    return {
      ...rest,
      col: cell.col,
      row: cell.row,
      squares: cell.squares,
    };
  });
  const walls = scene.walls.map((w) => {
    const p1 = worldToGridVertex(g, w.x1, w.y1);
    const p2 = worldToGridVertex(g, w.x2, w.y2);
    return {
      ...w,
      c1: p1.c,
      r1: p1.r,
      c2: p2.c,
      r2: p2.r,
    };
  });
  const lights = (scene.lights as Array<Record<string, unknown>>).map((l) => {
    const lx = isFiniteNum(l.x) ? l.x : 0;
    const ly = isFiniteNum(l.y) ? l.y : 0;
    const cell = worldToGridToken(g, lx, ly);
    return { ...l, col: cell.col, row: cell.row };
  });
  return {
    id: scene.id,
    campaignId: scene.campaignId,
    name: scene.name,
    version: scene.version,
    updatedAt: scene.updatedAt,
    hasMap: scene.hasMap,
    hasFog: scene.hasFog,
    hasPaint: scene.hasPaint,
    grid: scene.grid,
    camera: scene.camera,
    fog: scene.fog,
    los: scene.los,
    lighting: scene.lighting,
    tokens,
    walls,
    lights,
    paintObjects: scene.paintObjects,
    mapObjects: scene.mapObjects,
    automations: scene.automations,
    combat: scene.combat,
  };
}

function normalizeCombatInput(
  raw: Record<string, unknown>,
  scene: ServerSceneState
): ServerCombatState {
  const rawEntries = Array.isArray(raw.entries) ? raw.entries : [];
  const entries: ServerCombatEntry[] = rawEntries.slice(0, 200).map((item, idx) => {
    const rec = (item ?? {}) as Record<string, unknown>;
    let tokenIds: number[] = Array.isArray(rec.tokenIds)
      ? rec.tokenIds.map(Number).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    if (tokenIds.length === 0 && isFiniteNum(rec.tokenId)) {
      tokenIds = [Math.floor(rec.tokenId)];
    }
    const labelStr =
      typeof rec.label === 'string' && rec.label.trim()
        ? rec.label.trim().slice(0, 64)
        : typeof rec.tokenLabel === 'string' && rec.tokenLabel.trim()
        ? rec.tokenLabel.trim().slice(0, 64)
        : `Combatant ${idx + 1}`;
    if (tokenIds.length === 0) {
      const lookup =
        typeof rec.tokenLabel === 'string' && rec.tokenLabel.trim()
          ? rec.tokenLabel.trim().toLowerCase()
          : labelStr.toLowerCase();
      const matched = scene.tokens.find((t) => t.label.toLowerCase() === lookup);
      if (matched) tokenIds = [matched.id];
    }
    const linkedToken =
      tokenIds.length > 0
        ? scene.tokens.find((t) => t.id === tokenIds[0])
        : undefined;
    const key =
      typeof rec.key === 'string' && rec.key.trim()
        ? rec.key.trim().slice(0, 64)
        : tokenIds.length > 0
        ? `tok:${tokenIds[0]}`
        : `entry:${idx + 1}:${labelStr.toLowerCase()}`;
    const init = isFiniteNum(rec.init) ? rec.init : null;
    const hp = isFiniteNum(rec.hp) ? rec.hp : null;
    const maxHp = isFiniteNum(rec.maxHp) ? rec.maxHp : null;
    const conditions = Array.isArray(rec.conditions)
      ? rec.conditions.map((c) => String(c).trim()).filter(Boolean).slice(0, 20)
      : undefined;
    const hidden =
      typeof rec.hidden === 'boolean'
        ? rec.hidden
        : Boolean(linkedToken?.hidden);
    return {
      key,
      label: linkedToken && !rec.label ? linkedToken.label : labelStr,
      tokenIds,
      characterId: isFiniteNum(rec.characterId)
        ? rec.characterId
        : linkedToken?.characterId ?? null,
      init,
      ...(hp !== null ? { hp } : {}),
      ...(maxHp !== null ? { maxHp } : {}),
      ...(conditions && conditions.length > 0 ? { conditions } : {}),
      ...(hidden ? { hidden } : {}),
    };
  });

  if (raw.sort === true) {
    entries.sort((a, b) => {
      const ai = a.init ?? -9999;
      const bi = b.init ?? -9999;
      return bi - ai;
    });
  }

  return {
    started: Boolean(raw.started),
    round: isFiniteNum(raw.round) ? Math.max(0, Math.floor(raw.round)) : 0,
    activeKey:
      typeof raw.activeKey === 'string' && raw.activeKey.trim()
        ? raw.activeKey.trim()
        : null,
    entries,
  };
}

function normalizeLightsInput(
  rawLights: unknown[],
  scene: ServerSceneState
): Array<Record<string, unknown>> {
  const g = scene.grid;
  let nextId = 1;
  for (const existing of scene.lights as Array<{ id?: number }>) {
    if (typeof existing?.id === 'number' && existing.id >= nextId) {
      nextId = existing.id + 1;
    }
  }
  return rawLights.slice(0, 500).map((item) => {
    const rec = (item ?? {}) as Record<string, unknown>;
    const id =
      isFiniteNum(rec.id) && rec.id > 0 ? Math.floor(rec.id) : nextId++;
    let x = isFiniteNum(rec.x) ? rec.x : 0;
    let y = isFiniteNum(rec.y) ? rec.y : 0;
    if (isFiniteNum(rec.col) && isFiniteNum(rec.row)) {
      const pt = gridToWorldTokenCenter(g, rec.col, rec.row, 1);
      x = pt.x;
      y = pt.y;
    }
    let attachedTokenId: number | null =
      isFiniteNum(rec.attachedTokenId) ? rec.attachedTokenId : null;
    if (attachedTokenId === null && typeof rec.attachedTokenLabel === 'string') {
      const target = scene.tokens.find(
        (t) => t.label.toLowerCase() === String(rec.attachedTokenLabel).toLowerCase()
      );
      if (target) {
        attachedTokenId = target.id;
        x = target.x;
        y = target.y;
      }
    } else if (attachedTokenId !== null) {
      const target = scene.tokens.find((t) => t.id === attachedTokenId);
      if (target) {
        x = target.x;
        y = target.y;
      }
    }
    const kind =
      rec.kind === 'light-spell' || rec.kind === 'darkness-spell'
        ? rec.kind
        : 'mundane';
    return {
      id,
      ownerId: isFiniteNum(rec.ownerId) ? rec.ownerId : null,
      attachedTokenId,
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 80) : 'Light',
      kind,
      spellLevel: isFiniteNum(rec.spellLevel) ? rec.spellLevel : 0,
      x,
      y,
      enabled: rec.enabled !== false,
      innerRadiusFt: isFiniteNum(rec.innerRadiusFt) ? rec.innerRadiusFt : 20,
      outerRadiusFt: isFiniteNum(rec.outerRadiusFt) ? rec.outerRadiusFt : 40,
      color: typeof rec.color === 'string' ? rec.color.slice(0, 32) : '#ffcf70',
    };
  });
}

function normalizeAmbientZonesInput(
  rawZones: unknown[],
  grid: ServerSceneState['grid']
): NonNullable<ServerSceneState['lighting']['zones']> {
  const validAmbients = new Set(['bright', 'normal', 'dim', 'darkness']);
  let nextId = 1;
  const out: NonNullable<ServerSceneState['lighting']['zones']> = [];
  for (const item of rawZones) {
    const z = (item ?? {}) as Record<string, unknown>;
    const ambient =
      typeof z.ambient === 'string' && validAmbients.has(z.ambient)
        ? (z.ambient as 'bright' | 'normal' | 'dim' | 'darkness')
        : 'dim';
    const shape = z.shape === 'circle' ? 'circle' : 'rect';
    let x = isFiniteNum(z.x) ? z.x : 0;
    let y = isFiniteNum(z.y) ? z.y : 0;
    let w = isFiniteNum(z.w) ? z.w : grid.size * 4;
    let h = isFiniteNum(z.h) ? z.h : grid.size * 4;
    if (isFiniteNum(z.col) && isFiniteNum(z.row)) {
      const pt = gridVertexToWorld(grid, z.col, z.row);
      x = pt.x;
      y = pt.y;
      if (isFiniteNum(z.cols)) w = z.cols * grid.size;
      if (isFiniteNum(z.rows)) h = z.rows * grid.size;
    }
    out.push({
      id: isFiniteNum(z.id) && z.id > 0 ? Math.floor(z.id) : nextId++,
      name: typeof z.name === 'string' ? z.name.slice(0, 80) : 'Ambient Zone',
      shape,
      ambient,
      enabled: z.enabled !== false,
      x,
      y,
      w: Math.max(8, w),
      h: Math.max(8, h),
    });
  }
  return out;
}

function createWallInScene(
  scene: ServerSceneState,
  rec: Record<string, unknown>
): ServerWall | null {
  const g = scene.grid;
  let x1 = isFiniteNum(rec.x1) ? rec.x1 : NaN;
  let y1 = isFiniteNum(rec.y1) ? rec.y1 : NaN;
  let x2 = isFiniteNum(rec.x2) ? rec.x2 : NaN;
  let y2 = isFiniteNum(rec.y2) ? rec.y2 : NaN;
  if (
    isFiniteNum(rec.c1) &&
    isFiniteNum(rec.r1) &&
    isFiniteNum(rec.c2) &&
    isFiniteNum(rec.r2)
  ) {
    const p1 = gridVertexToWorld(g, rec.c1, rec.r1);
    const p2 = gridVertexToWorld(g, rec.c2, rec.r2);
    x1 = p1.x;
    y1 = p1.y;
    x2 = p2.x;
    y2 = p2.y;
  }
  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
    return null;
  }
  const mx = isFiniteNum(rec.mx) ? rec.mx : null;
  const my = isFiniteNum(rec.my) ? rec.my : null;
  const wType: 'wall' | 'door' =
    rec.type === 'door' || rec.wallType === 'door' ? 'door' : 'wall';
  const isSecret = wType === 'door' && Boolean(rec.secret);
  const revealed = wType === 'door' ? Boolean(rec.revealed) : false;
  const open = wType === 'door' ? Boolean(rec.open) : false;
  const groupId =
    wType === 'wall' && typeof rec.groupId === 'string' && rec.groupId.trim()
      ? rec.groupId.trim().slice(0, 64)
      : null;

  const ins = db
    .prepare(
      'INSERT INTO walls (scene_id, type, x1, y1, x2, y2, mx, my, group_id, open, secret, revealed, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
    )
    .run(
      scene.id,
      wType,
      x1,
      y1,
      x2,
      y2,
      mx,
      my,
      groupId,
      open ? 1 : 0,
      isSecret ? 1 : 0,
      revealed ? 1 : 0
    );

  const wall: ServerWall = {
    id: Number(ins.lastInsertRowid),
    type: wType,
    x1,
    y1,
    x2,
    y2,
    mx,
    my,
    groupId,
    open,
    secret: isSecret,
    revealed,
    version: 1,
  };
  scene.walls.push(wall);
  return wall;
}

function createTokenInScene(
  scene: ServerSceneState,
  rec: Record<string, unknown>
): ServerToken | null {
  const g = scene.grid;
  const squares = isFiniteNum(rec.squares) && rec.squares >= 1 ? rec.squares : 1;
  let x = isFiniteNum(rec.x) ? rec.x : NaN;
  let y = isFiniteNum(rec.y) ? rec.y : NaN;
  if (isFiniteNum(rec.col) && isFiniteNum(rec.row)) {
    const pt = gridToWorldTokenCenter(g, rec.col, rec.row, squares);
    x = pt.x;
    y = pt.y;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  const color = String(rec.color ?? '#10b981').slice(0, 16);
  const label = String(rec.label ?? 'T').trim().slice(0, 32) || 'T';
  const characterId = isFiniteNum(rec.characterId) ? rec.characterId : null;
  let size = isFiniteNum(rec.size)
    ? Math.min(1024, Math.max(8, rec.size))
    : undefined;
  if (size === undefined && squares > 1) {
    size = Math.round((squares * g.size) / 2 - 2);
  }
  const rotation = isFiniteNum(rec.rotation) ? rec.rotation : 0;
  const vision =
    rec.vision === 'auto' ||
    rec.vision === 'normal' ||
    rec.vision === 'low-light' ||
    rec.vision === 'darkvision'
      ? rec.vision
      : null;
  const hidden = Boolean(rec.hidden);
  const controlledBy = Array.isArray(rec.controlledBy)
    ? rec.controlledBy
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n) && n > 0)
    : null;
  const avatarUrl =
    typeof rec.avatarUrl === 'string' && rec.avatarUrl.trim()
      ? rec.avatarUrl.trim().slice(0, 500)
      : null;
  let ownerId: number | null = isFiniteNum(rec.ownerId) ? rec.ownerId : null;
  if (ownerId === null && characterId !== null) {
    const charRow = db
      .prepare('SELECT owner_id, category, data_json FROM characters WHERE id = ?')
      .get(characterId) as
      | { owner_id: number | null; category: string; data_json: string }
      | undefined;
    if (charRow && charRow.category === 'pc' && charRow.owner_id !== null) {
      ownerId = charRow.owner_id;
    }
  }

  let resolvedAvatarUrl = avatarUrl;
  if (!resolvedAvatarUrl && characterId !== null) {
    const charRow = db
      .prepare('SELECT data_json FROM characters WHERE id = ?')
      .get(characterId) as { data_json: string } | undefined;
    if (charRow) {
      try {
        const parsed = JSON.parse(charRow.data_json) as { avatarUrl?: string };
        if (parsed.avatarUrl) resolvedAvatarUrl = parsed.avatarUrl;
      } catch {
        // ignore
      }
    }
  }

  const ins = db
    .prepare(
      'INSERT INTO tokens (scene_id, owner_id, controlled_by_json, character_id, x, y, color, label, size, rotation, vision, hidden, avatar_url, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
    )
    .run(
      scene.id,
      ownerId,
      controlledBy ? JSON.stringify(controlledBy) : null,
      characterId,
      x,
      y,
      color,
      label,
      size ?? null,
      rotation,
      vision,
      hidden ? 1 : 0,
      resolvedAvatarUrl
    );

  const token: ServerToken = {
    id: Number(ins.lastInsertRowid),
    ownerId,
    ...(controlledBy ? { controlledBy } : {}),
    characterId,
    x,
    y,
    color,
    label,
    ...(size ? { size } : {}),
    ...(rotation !== 0 ? { rotation } : {}),
    ...(vision ? { vision } : {}),
    ...(hidden ? { hidden } : {}),
    ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : {}),
    version: 1,
  };
  scene.tokens.push(token);
  return token;
}

function serializeCharacterRowSimple(row: {
  id: number;
  owner_id: number | null;
  category: string;
  name: string;
  data_json: string;
  created_at: string;
  updated_at: string;
}) {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(row.data_json) as Record<string, unknown>;
  } catch {
    data = {};
  }
  return {
    id: row.id,
    ownerId: row.owner_id,
    category: row.category,
    name: row.name,
    data,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function registerGmApi(app: Express): void {
  const router = express.Router();
  router.use(requireLocalGmToken);

  // Health & directory
  router.get('/health', (_req: Request, res: Response) => {
    const campaigns = db
      .prepare('SELECT id, name, created_at AS createdAt FROM campaigns ORDER BY id ASC')
      .all();
    const users = db
      .prepare(
        'SELECT id, username, display_name AS displayName, role, is_admin AS isAdmin, is_active AS isActive FROM users ORDER BY id ASC'
      )
      .all();
    res.json({
      ok: true,
      tokenFile: GM_TOKEN_FILE,
      campaigns,
      users,
    });
  });

  // Idempotently ensure campaign (default "Kingmaker") and member roles
  router.post('/ensure-campaign', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      name?: string;
      playerUsername?: string;
    };
    const name = (body.name ?? 'Kingmaker').trim() || 'Kingmaker';
    const playerUsername = (body.playerUsername ?? 'players').trim();
    const gmUser = getDefaultGmUser();
    const now = new Date().toISOString();

    let camp = db
      .prepare('SELECT id, name, created_at AS createdAt FROM campaigns WHERE LOWER(name) = LOWER(?) LIMIT 1')
      .get(name) as { id: number; name: string; createdAt: string } | undefined;

    if (!camp) {
      const ins = db
        .prepare('INSERT INTO campaigns (name, created_by, created_at) VALUES (?, ?, ?)')
        .run(name, gmUser.id, now);
      const id = Number(ins.lastInsertRowid);
      seedCampaignDefaults(id);
      camp = { id, name, createdAt: now };
    } else {
      ensureCampaignDefaultScene(camp.id);
    }

    db.prepare(
      `INSERT INTO campaign_members (campaign_id, user_id, role, status, joined_at)
       VALUES (?, ?, 'gm', 'active', ?)
       ON CONFLICT(campaign_id, user_id) DO UPDATE SET role = 'gm', status = 'active'`
    ).run(camp.id, gmUser.id, now);

    let playerUser = db
      .prepare(
        'SELECT id, username, display_name AS displayName, role FROM users WHERE LOWER(username) = LOWER(?) AND is_active = 1 LIMIT 1'
      )
      .get(playerUsername) as
      | { id: number; username: string; displayName: string; role: string }
      | undefined;

    if (!playerUser) {
      playerUser = db
        .prepare(
          "SELECT id, username, display_name AS displayName, role FROM users WHERE is_active = 1 AND is_admin = 0 ORDER BY id ASC LIMIT 1"
        )
        .get() as
        | { id: number; username: string; displayName: string; role: string }
        | undefined;
    }

    if (playerUser) {
      db.prepare(
        `INSERT INTO campaign_members (campaign_id, user_id, role, status, joined_at)
         VALUES (?, ?, 'player', 'active', ?)
         ON CONFLICT(campaign_id, user_id) DO UPDATE SET status = 'active'`
      ).run(camp.id, playerUser.id, now);
    }

    res.json({
      campaign: camp,
      gmUser,
      playerUser: playerUser ?? null,
    });
  });

  // Full GM board state in grid + pixel coordinates
  router.get('/state', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    ensureCampaignDefaultScene(campaignId);
    const scene = getAuthoritativeScene(campaignId);
    if (!scene) {
      res.status(404).json({ error: 'No active scene found' });
      return;
    }
    const sinceEventId = Number(req.query.sinceEventId ?? 0) || 0;
    const chatLimit = Math.min(50, Math.max(1, Number(req.query.chatLimit ?? 15) || 15));
    const recentChat = db
      .prepare(
        `SELECT id, sender_name AS senderName, message, roll_result AS rollResult, created_at AS createdAt
         FROM chat_messages WHERE campaign_id = ? ORDER BY id DESC LIMIT ?`
      )
      .all(campaignId, chatLimit)
      .reverse();

    const events = getCampaignEvents(campaignId, sinceEventId);
    const latestEventId =
      events.length > 0 ? events[events.length - 1].eventId : sinceEventId;

    const scenes = db
      .prepare(
        `SELECT id, name, is_active AS isActive, is_default AS isDefault, updated_at AS updatedAt,
                (map_storage_path IS NOT NULL OR map_blob IS NOT NULL) AS hasMap
         FROM scenes WHERE campaign_id = ? ORDER BY is_default DESC, id ASC`
      )
      .all(campaignId)
      .map((r) => {
        const row = r as Record<string, unknown>;
        return {
          ...row,
          isActive: Boolean(row.isActive),
          isDefault: Boolean(row.isDefault),
          hasMap: Boolean(row.hasMap),
        };
      });

    res.json({
      campaignId,
      scene: annotateSceneForGm(scene),
      scenes,
      chat: recentChat,
      events,
      latestEventId,
    });
  });

  router.get('/events', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const sinceEventId = Number(req.query.sinceEventId ?? 0) || 0;
    const events = getCampaignEvents(campaignId, sinceEventId);
    const latestEventId =
      events.length > 0 ? events[events.length - 1].eventId : sinceEventId;
    res.json({ campaignId, events, latestEventId });
  });

  // Scenes CRUD
  router.get('/scenes', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    flushAuthoritativeStateNow(campaignId);
    ensureCampaignDefaultScene(campaignId);
    const scenes = db
      .prepare(
        `SELECT id, name, is_active AS isActive, is_default AS isDefault, updated_at AS updatedAt,
                (map_storage_path IS NOT NULL OR map_blob IS NOT NULL) AS hasMap,
                (fog_storage_path IS NOT NULL OR fog_blob IS NOT NULL) AS hasFog
         FROM scenes WHERE campaign_id = ? ORDER BY is_default DESC, id ASC`
      )
      .all(campaignId)
      .map((r) => {
        const row = r as Record<string, unknown>;
        return {
          ...row,
          isActive: Boolean(row.isActive),
          isDefault: Boolean(row.isDefault),
          hasMap: Boolean(row.hasMap),
          hasFog: Boolean(row.hasFog),
        };
      });
    res.json({ campaignId, scenes });
  });

  router.post('/scenes', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    flushAuthoritativeStateNow(campaignId);
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as {
      name?: string;
      activate?: boolean;
      grid?: Partial<ServerSceneState['grid']>;
      fog?: Partial<ServerSceneState['fog']>;
      los?: Partial<ServerSceneState['los']>;
      lighting?: Partial<ServerSceneState['lighting']>;
    };
    const sceneName = (body.name ?? '').trim() || `Scene ${Date.now()}`;
    const activate = body.activate !== false;
    const now = new Date().toISOString();

    const grid = {
      size: 64,
      offsetX: 0,
      offsetY: 0,
      visible: true,
      color: '#ffffff',
      opacity: 0.25,
      ...(body.grid ?? {}),
    };
    const fog = {
      enabled: false,
      peek: false,
      brushSize: 100,
      ...(body.fog ?? {}),
    };
    const los = {
      enabled: false,
      peek: false,
      ...(body.los ?? {}),
    };
    const lighting = {
      enabled: false,
      ambient: 'bright' as const,
      zones: [],
      ...(body.lighting ?? {}),
    };

    let sceneId = 0;
    db.exec('BEGIN');
    try {
      if (activate) {
        db.prepare('UPDATE scenes SET is_active = 0 WHERE campaign_id = ?').run(campaignId);
      }
      const ins = db
        .prepare(
          `INSERT INTO scenes (campaign_id, name, owner_id, grid_json, camera_json, fog_json, los_json, lighting_json, is_active, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          campaignId,
          sceneName,
          gmUser.id,
          JSON.stringify(grid),
          JSON.stringify({ x: 0, y: 0, zoom: 1 }),
          JSON.stringify(fog),
          JSON.stringify(los),
          JSON.stringify(lighting),
          activate ? 1 : 0,
          now
        );
      sceneId = Number(ins.lastInsertRowid);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (activate) {
      const loaded = loadSceneFromDb(campaignId, sceneId)!;
      broadcastSnapshotToAll(campaignId);
      res.status(201).json({ scene: annotateSceneForGm(loaded) });
      return;
    }
    res.status(201).json({
      scene: { id: sceneId, campaignId, name: sceneName, isActive: false },
    });
  });

  router.post('/scenes/:id/activate', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    flushAuthoritativeStateNow(campaignId);
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT id, name FROM scenes WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as { id: number; name: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE scenes SET is_active = 0 WHERE campaign_id = ?').run(campaignId);
      db.prepare('UPDATE scenes SET is_active = 1 WHERE id = ? AND campaign_id = ?').run(
        id,
        campaignId
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    const loaded = loadSceneFromDb(campaignId, id)!;
    broadcastSnapshotToAll(campaignId);
    res.json({ scene: annotateSceneForGm(loaded) });
  });

  router.delete('/scenes/:id', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    flushAuthoritativeStateNow(campaignId);
    const id = Number(req.params.id);
    const row = db
      .prepare(
        'SELECT id, is_active, is_default, map_storage_path, fog_storage_path, paint_storage_path FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as
      | {
          id: number;
          is_active: number;
          is_default: number;
          map_storage_path: string | null;
          fog_storage_path: string | null;
          paint_storage_path: string | null;
        }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }
    if (row.is_default) {
      res.status(400).json({ error: 'Cannot delete the default scene' });
      return;
    }
    db.prepare('DELETE FROM scenes WHERE id = ? AND campaign_id = ?').run(id, campaignId);
    if (row.map_storage_path) deleteBlobIfUnreferenced(row.map_storage_path);
    if (row.fog_storage_path) deleteBlobFile(row.fog_storage_path);
    if (row.paint_storage_path) deleteBlobFile(row.paint_storage_path);

    if (row.is_active) {
      ensureCampaignDefaultScene(campaignId);
      const fallback = db
        .prepare('SELECT id FROM scenes WHERE campaign_id = ? ORDER BY is_default DESC, id ASC LIMIT 1')
        .get(campaignId) as { id: number } | undefined;
      if (fallback) {
        db.prepare('UPDATE scenes SET is_active = 1 WHERE id = ?').run(fallback.id);
        loadSceneFromDb(campaignId, fallback.id);
        broadcastSnapshotToAll(campaignId);
      }
    }
    res.json({ ok: true, deletedId: id });
  });

  // Update scene settings (name, grid, fog, los, lighting, camera)
  router.patch('/scenes/:id', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({
        error: 'Target scene must be active (pass "active" or activate the scene first)',
      });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (typeof body.name === 'string' && body.name.trim()) {
      scene.name = body.name.trim();
      db.prepare('UPDATE scenes SET name = ?, updated_at = ? WHERE id = ?').run(
        scene.name,
        new Date().toISOString(),
        scene.id
      );
      broadcastSnapshotToAll(campaignId);
    }

    if (body.grid && typeof body.grid === 'object') {
      const g = body.grid as Partial<ServerSceneState['grid']>;
      if (isFiniteNum(g.size) && g.size >= 16 && g.size <= 256) scene.grid.size = g.size;
      if (isFiniteNum(g.offsetX)) scene.grid.offsetX = g.offsetX;
      if (isFiniteNum(g.offsetY)) scene.grid.offsetY = g.offsetY;
      if (typeof g.visible === 'boolean') scene.grid.visible = g.visible;
      if (typeof g.color === 'string') scene.grid.color = g.color;
      if (isFiniteNum(g.opacity)) scene.grid.opacity = Math.min(1, Math.max(0, g.opacity));
      markCampaignSceneDirty(campaignId, { meta: true });
      broadcastDelta(campaignId, { type: 'grid:update', grid: { ...scene.grid } }, gmUser.id);
    }

    if (body.fog && typeof body.fog === 'object') {
      const f = body.fog as Partial<ServerSceneState['fog']>;
      if (typeof f.enabled === 'boolean') scene.fog.enabled = f.enabled;
      if (typeof f.peek === 'boolean') scene.fog.peek = f.peek;
      if (isFiniteNum(f.brushSize) && f.brushSize >= 10 && f.brushSize <= 500) {
        scene.fog.brushSize = f.brushSize;
      }
      markCampaignSceneDirty(campaignId, { meta: true });
      broadcastDelta(campaignId, { type: 'fog:update', fog: { ...scene.fog } }, gmUser.id);
    }

    if (body.los && typeof body.los === 'object') {
      const l = body.los as Partial<ServerSceneState['los']>;
      if (typeof l.enabled === 'boolean') scene.los.enabled = l.enabled;
      if (typeof l.peek === 'boolean') scene.los.peek = l.peek;
      if (typeof l.wallSnap === 'boolean') scene.los.wallSnap = l.wallSnap;
      markCampaignSceneDirty(campaignId, { meta: true });
      broadcastDelta(campaignId, { type: 'los:update', los: { ...scene.los } }, gmUser.id);
    }

    if (body.lighting && typeof body.lighting === 'object') {
      const l = body.lighting as Record<string, unknown>;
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
        scene.lighting.zones = normalizeAmbientZonesInput(l.zones, scene.grid);
      }
      markCampaignSceneDirty(campaignId, { meta: true });
      broadcastDelta(
        campaignId,
        { type: 'lighting:update', lighting: { ...scene.lighting } },
        gmUser.id
      );
    }

    if (body.camera && typeof body.camera === 'object') {
      const c = body.camera as Partial<ServerSceneState['camera']>;
      if (isFiniteNum(c.x)) scene.camera.x = c.x;
      if (isFiniteNum(c.y)) scene.camera.y = c.y;
      if (isFiniteNum(c.zoom) && c.zoom > 0) scene.camera.zoom = c.zoom;
      markCampaignSceneDirty(campaignId, { meta: true });
    }

    flushAuthoritativeStateNow(campaignId);
    res.json({ scene: annotateSceneForGm(scene) });
  });

  // Atomic scene blueprint apply (grid + los + fog + lighting + walls + tokens + lights)
  router.post('/scenes/:id/apply', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({
        error: 'Target scene must be active (pass "active" or activate the scene first)',
      });
      return;
    }
    const { scene } = target;
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (body.grid && typeof body.grid === 'object') {
      const g = body.grid as Partial<ServerSceneState['grid']>;
      if (isFiniteNum(g.size) && g.size >= 16 && g.size <= 256) scene.grid.size = g.size;
      if (isFiniteNum(g.offsetX)) scene.grid.offsetX = g.offsetX;
      if (isFiniteNum(g.offsetY)) scene.grid.offsetY = g.offsetY;
      if (typeof g.visible === 'boolean') scene.grid.visible = g.visible;
      if (typeof g.color === 'string') scene.grid.color = g.color;
      if (isFiniteNum(g.opacity)) scene.grid.opacity = Math.min(1, Math.max(0, g.opacity));
    }

    if (body.fog && typeof body.fog === 'object') {
      const f = body.fog as Partial<ServerSceneState['fog']>;
      if (typeof f.enabled === 'boolean') scene.fog.enabled = f.enabled;
      if (typeof f.peek === 'boolean') scene.fog.peek = f.peek;
      if (isFiniteNum(f.brushSize)) scene.fog.brushSize = f.brushSize;
    }

    if (body.los && typeof body.los === 'object') {
      const l = body.los as Partial<ServerSceneState['los']>;
      if (typeof l.enabled === 'boolean') scene.los.enabled = l.enabled;
      if (typeof l.peek === 'boolean') scene.los.peek = l.peek;
      if (typeof l.wallSnap === 'boolean') scene.los.wallSnap = l.wallSnap;
    }

    if (body.lighting && typeof body.lighting === 'object') {
      const l = body.lighting as Record<string, unknown>;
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
        scene.lighting.zones = normalizeAmbientZonesInput(l.zones, scene.grid);
      }
    }

    if (body.replaceWalls === true) {
      scene.walls.length = 0;
      db.prepare('DELETE FROM walls WHERE scene_id = ?').run(scene.id);
    }
    if (Array.isArray(body.walls)) {
      db.exec('BEGIN');
      try {
        for (const item of body.walls) {
          if (item && typeof item === 'object') {
            createWallInScene(scene, item as Record<string, unknown>);
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }

    if (body.replaceTokens === true) {
      scene.tokens.length = 0;
      db.prepare('DELETE FROM tokens WHERE scene_id = ?').run(scene.id);
    }
    if (Array.isArray(body.tokens)) {
      db.exec('BEGIN');
      try {
        for (const item of body.tokens) {
          if (item && typeof item === 'object') {
            createTokenInScene(scene, item as Record<string, unknown>);
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }

    if (Array.isArray(body.lights)) {
      scene.lights = normalizeLightsInput(body.lights, scene);
    }

    if (body.combat && typeof body.combat === 'object') {
      scene.combat = normalizeCombatInput(body.combat as Record<string, unknown>, scene);
    }

    markCampaignSceneDirty(campaignId, { meta: true, tokens: true, walls: true });
    flushAuthoritativeStateNow(campaignId);
    broadcastSnapshotToAll(campaignId);
    res.json({ scene: annotateSceneForGm(scene) });
  });

  // Map binary upload/download
  router.put(
    '/scenes/:id/map',
    express.raw({ type: '*/*', limit: '250mb' }),
    (req: Request, res: Response) => {
      const campaignId = resolveCampaignId(req);
      if (!campaignId) {
        res.status(404).json({ error: 'No campaign found' });
        return;
      }
      const gmUser = getDefaultGmUser();
      const rawId = String(req.params.id);
      const id =
        rawId === 'active'
          ? getAuthoritativeScene(campaignId)?.id ?? 0
          : Number(rawId);
      const existing = db
        .prepare('SELECT id, map_storage_path FROM scenes WHERE id = ? AND campaign_id = ?')
        .get(id, campaignId) as
        | { id: number; map_storage_path: string | null }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Scene not found' });
        return;
      }
      const body = req.body as Buffer;
      const check = validateMapMediaMagicBytes(body);
      if (!check.valid || !check.mime) {
        res.status(400).json({ error: 'Invalid or unsupported map media file' });
        return;
      }
      const mapStorage = writeBlobFile(`scene-map-${id}`, check.mime, body);
      db.prepare(
        'UPDATE scenes SET map_storage_path = ?, map_blob = NULL, map_mime = ?, updated_at = ? WHERE id = ?'
      ).run(mapStorage, check.mime, new Date().toISOString(), id);
      if (existing.map_storage_path && existing.map_storage_path !== mapStorage) {
        deleteBlobIfUnreferenced(existing.map_storage_path);
      }
      recordAuditLog({
        userId: gmUser.id,
        username: gmUser.username,
        action: 'gm:map:upload',
        targetType: 'scene',
        targetId: id,
        details: { mime: check.mime, bytes: body.length },
      });
      markBlobUpdated(campaignId, 'map', gmUser.id, id);
      res.json({ ok: true, sceneId: id, mime: check.mime, size: body.length });
    }
  );

  router.get('/scenes/:id/map', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).end();
      return;
    }
    const rawId = String(req.params.id);
    const id =
      rawId === 'active'
        ? getAuthoritativeScene(campaignId)?.id ?? 0
        : Number(rawId);
    const row = db
      .prepare(
        'SELECT map_storage_path, map_blob, map_mime FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as
      | {
          map_storage_path: string | null;
          map_blob: Uint8Array | null;
          map_mime: string | null;
        }
      | undefined;
    if (!row) {
      res.status(404).end();
      return;
    }
    const mime = row.map_mime || 'image/png';
    const diskPath = resolveBlobFilePath(row.map_storage_path);
    if (diskPath) {
      streamProtectedBlobFile(req, res, diskPath, mime);
      return;
    }
    if (row.map_blob && row.map_blob.byteLength > 0) {
      sendProtectedBinary(res, row.map_blob, mime);
      return;
    }
    res.status(404).end();
  });

  // Fog PNG upload/download
  router.put(
    '/scenes/:id/fog',
    express.raw({ type: '*/*', limit: '25mb' }),
    (req: Request, res: Response) => {
      const campaignId = resolveCampaignId(req);
      if (!campaignId) {
        res.status(404).json({ error: 'No campaign found' });
        return;
      }
      const gmUser = getDefaultGmUser();
      const rawId = String(req.params.id);
      const id =
        rawId === 'active'
          ? getAuthoritativeScene(campaignId)?.id ?? 0
          : Number(rawId);
      const existing = db
        .prepare('SELECT id, fog_storage_path FROM scenes WHERE id = ? AND campaign_id = ?')
        .get(id, campaignId) as
        | { id: number; fog_storage_path: string | null }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Scene not found' });
        return;
      }
      const body = req.body as Buffer;
      const check = validateImageMagicBytes(body);
      if (!check.valid || check.mime !== 'image/png') {
        res.status(400).json({ error: 'Fog layer must be a valid PNG image' });
        return;
      }
      const fogStorage = writeBlobFile(`scene-fog-${id}`, 'image/png', body);
      db.prepare(
        'UPDATE scenes SET fog_storage_path = ?, fog_blob = NULL, updated_at = ? WHERE id = ?'
      ).run(fogStorage, new Date().toISOString(), id);
      if (existing.fog_storage_path && existing.fog_storage_path !== fogStorage) {
        deleteBlobFile(existing.fog_storage_path);
      }
      markBlobUpdated(campaignId, 'fog', gmUser.id, id);
      res.json({ ok: true, sceneId: id, size: body.length });
    }
  );

  router.get('/scenes/:id/fog', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).end();
      return;
    }
    const rawId = String(req.params.id);
    const id =
      rawId === 'active'
        ? getAuthoritativeScene(campaignId)?.id ?? 0
        : Number(rawId);
    const row = db
      .prepare(
        'SELECT fog_storage_path, fog_blob FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as
      | { fog_storage_path: string | null; fog_blob: Uint8Array | null }
      | undefined;
    if (!row) {
      res.status(404).end();
      return;
    }
    const diskPath = resolveBlobFilePath(row.fog_storage_path);
    if (diskPath) {
      streamProtectedBlobFile(req, res, diskPath, 'image/png');
      return;
    }
    if (row.fog_blob && row.fog_blob.byteLength > 0) {
      sendProtectedBinary(res, row.fog_blob, 'image/png');
      return;
    }
    res.status(404).end();
  });

  // Tokens CRUD
  router.post('/scenes/:id/tokens', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const body = req.body as Record<string, unknown> | Array<Record<string, unknown>>;
    const items = Array.isArray(body)
      ? body
      : Array.isArray((body as Record<string, unknown>)?.tokens)
      ? ((body as Record<string, unknown>).tokens as Array<Record<string, unknown>>)
      : [body];

    const created: ServerToken[] = [];
    for (const item of items) {
      const tok = createTokenInScene(scene, item);
      if (tok) {
        created.push(tok);
        broadcastDelta(campaignId, { type: 'token:add', token: tok }, gmUser.id);
      }
    }
    markCampaignSceneDirty(campaignId, { tokens: true });
    flushAuthoritativeStateNow(campaignId);
    res.status(201).json({
      tokens: created.map((t) => ({
        ...t,
        ...worldToGridToken(scene.grid, t.x, t.y, t.size),
      })),
    });
  });

  router.patch('/scenes/:id/tokens/:tokenId', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const tokenId = Number(req.params.tokenId);
    const token = scene.tokens.find((t) => t.id === tokenId);
    if (!token) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const g = scene.grid;

    let moved = false;
    if (isFiniteNum(body.size)) {
      token.size = Math.min(1024, Math.max(8, body.size));
      moved = true;
    } else if (isFiniteNum(body.squares) && body.squares >= 1) {
      token.size =
        body.squares > 1
          ? Math.round((body.squares * g.size) / 2 - 2)
          : Math.round(g.size * 0.42);
      moved = true;
    }
    if (isFiniteNum(body.col) && isFiniteNum(body.row)) {
      const sq =
        isFiniteNum(body.squares) && body.squares >= 1
          ? body.squares
          : worldToGridToken(g, token.x, token.y, token.size).squares;
      const pt = gridToWorldTokenCenter(g, body.col, body.row, sq);
      token.x = pt.x;
      token.y = pt.y;
      moved = true;
    } else {
      if (isFiniteNum(body.x)) {
        token.x = body.x;
        moved = true;
      }
      if (isFiniteNum(body.y)) {
        token.y = body.y;
        moved = true;
      }
    }
    if (isFiniteNum(body.rotation)) {
      token.rotation = body.rotation;
      moved = true;
    }
    if (moved) {
      token.version++;
      // Keep any attached lights synced to token position
      let lightsChanged = false;
      for (const l of scene.lights as Array<Record<string, unknown>>) {
        if (l.attachedTokenId === token.id) {
          l.x = token.x;
          l.y = token.y;
          lightsChanged = true;
        }
      }
      broadcastDelta(
        campaignId,
        {
          type: 'token:move',
          id: token.id,
          x: token.x,
          y: token.y,
          ...(token.size ? { size: token.size } : {}),
          ...(token.rotation !== undefined ? { rotation: token.rotation } : {}),
          version: token.version,
        },
        gmUser.id
      );
      if (lightsChanged) {
        broadcastDelta(campaignId, { type: 'lights:sync', lights: scene.lights }, gmUser.id);
      }
    }

    if (typeof body.label === 'string' && body.label.trim()) {
      token.label = body.label.trim().slice(0, 32);
      token.version++;
      broadcastDelta(
        campaignId,
        { type: 'token:rename', id: token.id, label: token.label, version: token.version },
        gmUser.id
      );
    }

    if (typeof body.color === 'string' && body.color.trim()) {
      token.color = body.color.trim().slice(0, 16);
      token.version++;
      broadcastDelta(
        campaignId,
        { type: 'token:color', id: token.id, color: token.color, version: token.version },
        gmUser.id
      );
    }

    if ('vision' in body) {
      const v = body.vision;
      token.vision =
        v === 'auto' || v === 'normal' || v === 'low-light' || v === 'darkvision'
          ? v
          : null;
      token.version++;
      broadcastDelta(
        campaignId,
        { type: 'token:vision', id: token.id, vision: token.vision, version: token.version },
        gmUser.id
      );
    }

    if ('controlledBy' in body) {
      token.controlledBy = Array.isArray(body.controlledBy)
        ? body.controlledBy.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : null;
      token.version++;
      broadcastDelta(
        campaignId,
        {
          type: 'token:control',
          id: token.id,
          controlledBy: token.controlledBy ?? null,
          version: token.version,
        },
        gmUser.id
      );
    }

    if ('avatarUrl' in body) {
      token.avatarUrl =
        typeof body.avatarUrl === 'string' && body.avatarUrl.trim()
          ? body.avatarUrl.trim().slice(0, 500)
          : null;
      token.version++;
      broadcastDelta(
        campaignId,
        {
          type: 'token:avatar',
          id: token.id,
          avatarUrl: token.avatarUrl,
          version: token.version,
        },
        gmUser.id
      );
    }

    if (typeof body.hidden === 'boolean' && Boolean(token.hidden) !== body.hidden) {
      token.hidden = body.hidden;
      token.version++;
      broadcastTokenHidden(campaignId, token, gmUser.id);
    }

    markCampaignSceneDirty(campaignId, { tokens: true, meta: true });
    flushAuthoritativeStateNow(campaignId);
    res.json({
      token: {
        ...token,
        ...worldToGridToken(scene.grid, token.x, token.y, token.size),
      },
    });
  });

  router.delete('/scenes/:id/tokens/:tokenId', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const tokenId = Number(req.params.tokenId);
    const idx = scene.tokens.findIndex((t) => t.id === tokenId);
    if (idx === -1) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }
    scene.tokens.splice(idx, 1);
    markCampaignSceneDirty(campaignId, { tokens: true });
    broadcastDelta(campaignId, { type: 'token:delete', id: tokenId }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ ok: true, deletedId: tokenId });
  });

  // Walls / Doors / Secret Doors
  router.post('/scenes/:id/walls', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const body = req.body as Record<string, unknown> | Array<Record<string, unknown>>;
    const replace = !Array.isArray(body) && body?.replace === true;
    const items = Array.isArray(body)
      ? body
      : Array.isArray((body as Record<string, unknown>)?.walls)
      ? ((body as Record<string, unknown>).walls as Array<Record<string, unknown>>)
      : [body];

    if (replace) {
      scene.walls.length = 0;
      db.prepare('DELETE FROM walls WHERE scene_id = ?').run(scene.id);
      broadcastDelta(campaignId, { type: 'wall:clear' }, gmUser.id);
    }

    const created: ServerWall[] = [];
    db.exec('BEGIN');
    try {
      for (const item of items) {
        if (item && typeof item === 'object') {
          const w = createWallInScene(scene, item);
          if (w) created.push(w);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (created.length > 0) {
      broadcastDelta(campaignId, { type: 'wall:add-many', walls: created }, gmUser.id);
    }
    markCampaignSceneDirty(campaignId, { walls: true });
    flushAuthoritativeStateNow(campaignId);
    res.status(201).json({ walls: created });
  });

  router.patch('/scenes/:id/walls/:wallId', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const wallId = Number(req.params.wallId);
    const wall = scene.walls.find((w) => w.id === wallId);
    if (!wall) {
      res.status(404).json({ error: 'Wall or door not found' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const g = scene.grid;
    if (
      isFiniteNum(body.c1) &&
      isFiniteNum(body.r1) &&
      isFiniteNum(body.c2) &&
      isFiniteNum(body.r2)
    ) {
      const p1 = gridVertexToWorld(g, body.c1, body.r1);
      const p2 = gridVertexToWorld(g, body.c2, body.r2);
      wall.x1 = p1.x;
      wall.y1 = p1.y;
      wall.x2 = p2.x;
      wall.y2 = p2.y;
    } else {
      if (isFiniteNum(body.x1)) wall.x1 = body.x1;
      if (isFiniteNum(body.y1)) wall.y1 = body.y1;
      if (isFiniteNum(body.x2)) wall.x2 = body.x2;
      if (isFiniteNum(body.y2)) wall.y2 = body.y2;
    }
    if (typeof body.open === 'boolean') wall.open = body.open;
    if (body.toggle === true && wall.type === 'door') wall.open = !wall.open;
    if (typeof body.secret === 'boolean') wall.secret = body.secret;
    if (typeof body.revealed === 'boolean') wall.revealed = body.revealed;
    wall.version++;

    markCampaignSceneDirty(campaignId, { walls: true });
    broadcastDelta(campaignId, { type: 'wall:update', wall: { ...wall } }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ wall });
  });

  router.delete('/scenes/:id/walls/:wallId', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const wallId = Number(req.params.wallId);
    const idx = scene.walls.findIndex((w) => w.id === wallId);
    if (idx === -1) {
      res.status(404).json({ error: 'Wall not found' });
      return;
    }
    scene.walls.splice(idx, 1);
    markCampaignSceneDirty(campaignId, { walls: true });
    broadcastDelta(campaignId, { type: 'wall:delete', id: wallId }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ ok: true, deletedId: wallId });
  });

  router.delete('/scenes/:id/walls', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    scene.walls.length = 0;
    markCampaignSceneDirty(campaignId, { walls: true });
    broadcastDelta(campaignId, { type: 'wall:clear' }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ ok: true });
  });

  // Lights
  router.put('/scenes/:id/lights', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const rawLights = Array.isArray(req.body)
      ? req.body
      : Array.isArray((req.body as Record<string, unknown>)?.lights)
      ? ((req.body as Record<string, unknown>).lights as unknown[])
      : [];
    scene.lights = normalizeLightsInput(rawLights, scene);
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'lights:sync', lights: scene.lights }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ lights: scene.lights });
  });

  router.post('/scenes/:id/lights', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const added = normalizeLightsInput([req.body], scene)[0];
    scene.lights = [...scene.lights, added];
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'lights:sync', lights: scene.lights }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.status(201).json({ light: added, lights: scene.lights });
  });

  router.delete('/scenes/:id/lights/:lightId', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const lightId = Number(req.params.lightId);
    scene.lights = (scene.lights as Array<{ id?: number }>).filter((l) => l.id !== lightId);
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'lights:sync', lights: scene.lights }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ ok: true, lights: scene.lights });
  });

  // Server-synced Combat Tracker
  router.get('/scenes/:id/combat', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    res.json({ combat: target.scene.combat });
  });

  router.put('/scenes/:id/combat', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    scene.combat = normalizeCombatInput((req.body ?? {}) as Record<string, unknown>, scene);
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'combat:sync', combat: scene.combat }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ combat: scene.combat });
  });

  router.post('/scenes/:id/combat/start', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as { announce?: boolean; focusCamera?: boolean; sort?: boolean };
    if (body.sort !== false && scene.combat.entries.length > 0) {
      scene.combat.entries.sort((a, b) => (b.init ?? -9999) - (a.init ?? -9999));
    }
    scene.combat.started = true;
    scene.combat.round = Math.max(1, scene.combat.round || 1);
    scene.combat.activeKey = scene.combat.entries[0]?.key ?? null;
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'combat:sync', combat: scene.combat }, gmUser.id);

    const active = scene.combat.entries.find((e) => e.key === scene.combat.activeKey);
    if (active && !active.hidden && body.focusCamera) {
      const tok = scene.tokens.find((t) => active.tokenIds.includes(t.id) && !t.hidden);
      if (tok) {
        broadcastDelta(
          campaignId,
          { type: 'camera:focus', x: tok.x, y: tok.y, targetRole: 'all' },
          gmUser.id
        );
      }
    }
    flushAuthoritativeStateNow(campaignId);
    res.json({ combat: scene.combat, active: active ?? null });
  });

  router.post('/scenes/:id/combat/next', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as { focusCamera?: boolean };
    const entries = scene.combat.entries;
    if (entries.length === 0) {
      res.status(400).json({ error: 'Combat tracker has no entries' });
      return;
    }
    if (!scene.combat.started || scene.combat.round <= 0) {
      scene.combat.started = true;
      scene.combat.round = 1;
      scene.combat.activeKey = entries[0].key;
    } else {
      const curIdx = entries.findIndex((e) => e.key === scene.combat.activeKey);
      let nextIdx = curIdx + 1;
      if (nextIdx >= entries.length) {
        nextIdx = 0;
        scene.combat.round += 1;
      }
      scene.combat.activeKey = entries[nextIdx].key;
    }
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'combat:sync', combat: scene.combat }, gmUser.id);

    const active = entries.find((e) => e.key === scene.combat.activeKey);
    if (active && !active.hidden && body.focusCamera) {
      const tok = scene.tokens.find((t) => active.tokenIds.includes(t.id) && !t.hidden);
      if (tok) {
        broadcastDelta(
          campaignId,
          { type: 'camera:focus', x: tok.x, y: tok.y, targetRole: 'all' },
          gmUser.id
        );
      }
    }
    flushAuthoritativeStateNow(campaignId);
    res.json({ combat: scene.combat, active: active ?? null });
  });

  router.post('/scenes/:id/combat/end', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const target = resolveTargetScene(campaignId, String(req.params.id));
    if (!target) {
      res.status(400).json({ error: 'Target scene must be active' });
      return;
    }
    const { scene } = target;
    const gmUser = getDefaultGmUser();
    scene.combat = { started: false, round: 0, activeKey: null, entries: [] };
    markCampaignSceneDirty(campaignId, { meta: true });
    broadcastDelta(campaignId, { type: 'combat:sync', combat: scene.combat }, gmUser.id);
    flushAuthoritativeStateNow(campaignId);
    res.json({ combat: scene.combat });
  });

  // GM Camera Focus
  router.post('/camera/focus', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const scene = getAuthoritativeScene(campaignId);
    if (!scene) {
      res.status(404).json({ error: 'No active scene' });
      return;
    }
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as Record<string, unknown>;
    let x = isFiniteNum(body.x) ? body.x : NaN;
    let y = isFiniteNum(body.y) ? body.y : NaN;

    if (body.token !== undefined && body.token !== null) {
      const ident = String(body.token).trim();
      const tok =
        (/^\d+$/.test(ident)
          ? scene.tokens.find((t) => t.id === Number(ident))
          : undefined) ??
        scene.tokens.find((t) => t.label.toLowerCase() === ident.toLowerCase()) ??
        scene.tokens.find((t) => t.label.toLowerCase().includes(ident.toLowerCase()));
      if (!tok) {
        res.status(404).json({ error: `Token not found: ${ident}` });
        return;
      }
      x = tok.x;
      y = tok.y;
    } else if (isFiniteNum(body.col) && isFiniteNum(body.row)) {
      const pt = gridToWorldTokenCenter(scene.grid, body.col, body.row, 1);
      x = pt.x;
      y = pt.y;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      res.status(400).json({ error: 'Provide token, col/row, or x/y' });
      return;
    }
    const zoom =
      isFiniteNum(body.zoom) && body.zoom >= 0.15 && body.zoom <= 8
        ? body.zoom
        : undefined;
    const targetRole =
      body.targetRole === 'player' || body.targetRole === 'gm'
        ? body.targetRole
        : 'all';
    broadcastDelta(
      campaignId,
      {
        type: 'camera:focus',
        x,
        y,
        ...(zoom !== undefined ? { zoom } : {}),
        targetRole,
      },
      gmUser.id
    );
    res.json({ ok: true, x, y, zoom: zoom ?? null, targetRole });
  });

  // Ping, Templates, Chat
  router.post('/ping', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const scene = getAuthoritativeScene(campaignId);
    if (!scene) {
      res.status(404).json({ error: 'No active scene' });
      return;
    }
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as Record<string, unknown>;
    let x = isFiniteNum(body.x) ? body.x : NaN;
    let y = isFiniteNum(body.y) ? body.y : NaN;
    if (isFiniteNum(body.col) && isFiniteNum(body.row)) {
      const pt = gridToWorldTokenCenter(scene.grid, body.col, body.row, 1);
      x = pt.x;
      y = pt.y;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      res.status(400).json({ error: 'Provide x/y or col/row' });
      return;
    }
    const color = typeof body.color === 'string' ? body.color.slice(0, 32) : '#facc15';
    const label = typeof body.label === 'string' ? body.label.slice(0, 32) : 'GM';
    broadcastDelta(campaignId, { type: 'map:ping', x, y, color, label }, gmUser.id);
    res.json({ ok: true, x, y, color, label });
  });

  router.put('/templates', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const gmUser = getDefaultGmUser();
    const templates = Array.isArray(req.body)
      ? req.body
      : Array.isArray((req.body as Record<string, unknown>)?.templates)
      ? ((req.body as Record<string, unknown>).templates as unknown[])
      : [];
    broadcastDelta(
      campaignId,
      { type: 'templates:sync', templates: templates.slice(0, 100) },
      gmUser.id
    );
    res.json({ ok: true, count: templates.length });
  });

  router.get('/chat', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
    const messages = db
      .prepare(
        `SELECT id, sender_name AS senderName, message, roll_result AS rollResult, created_at AS createdAt
         FROM chat_messages WHERE campaign_id = ? ORDER BY id DESC LIMIT ?`
      )
      .all(campaignId, limit)
      .reverse();
    res.json({ campaignId, messages });
  });

  router.post('/chat', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as {
      senderName?: string;
      message?: string;
      rollResult?: string | null;
    };
    const message = (body.message ?? '').trim();
    if (!message) {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    const senderName = (body.senderName ?? 'GM').trim().slice(0, 64) || 'GM';
    const rollResult =
      typeof body.rollResult === 'string' && body.rollResult.trim()
        ? body.rollResult.trim()
        : null;
    const now = new Date().toISOString();
    const ins = db
      .prepare(
        `INSERT INTO chat_messages (campaign_id, user_id, sender_name, message, roll_result, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(campaignId, gmUser.id, senderName, message, rollResult, now);
    const chatMsg = {
      id: Number(ins.lastInsertRowid),
      senderName,
      message,
      rollResult,
      createdAt: now,
    };
    broadcastDelta(campaignId, { type: 'chat:message', message: chatMsg }, gmUser.id);
    res.status(201).json({ message: chatMsg });
  });

  // Characters & Hero Lab / Bestiary import
  router.get('/characters', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    const scope = typeof req.query.scope === 'string' ? req.query.scope : 'campaign';
    const rows =
      scope === 'all' || !campaignId
        ? (db
            .prepare(
              'SELECT id, owner_id, category, name, data_json, created_at, updated_at FROM characters ORDER BY category ASC, name ASC'
            )
            .all() as Array<{
            id: number;
            owner_id: number | null;
            category: string;
            name: string;
            data_json: string;
            created_at: string;
            updated_at: string;
          }>)
        : (db
            .prepare(
              `SELECT c.id, c.owner_id, cc.category, c.name, c.data_json, c.created_at, c.updated_at
               FROM characters c
               JOIN campaign_characters cc ON cc.character_id = c.id
               WHERE cc.campaign_id = ?
               ORDER BY cc.category ASC, c.name ASC`
            )
            .all(campaignId) as Array<{
            id: number;
            owner_id: number | null;
            category: string;
            name: string;
            data_json: string;
            created_at: string;
            updated_at: string;
          }>);
    res.json({
      campaignId,
      characters: rows.map(serializeCharacterRowSimple),
    });
  });

  router.patch('/characters/:charId', (req: Request, res: Response) => {
    const charId = Number(req.params.charId);
    const existing = db
      .prepare(
        'SELECT id, owner_id, category, name, data_json, created_at, updated_at FROM characters WHERE id = ?'
      )
      .get(charId) as
      | {
          id: number;
          owner_id: number | null;
          category: string;
          name: string;
          data_json: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    let curData: Record<string, unknown> = {};
    try {
      curData = JSON.parse(existing.data_json) as Record<string, unknown>;
    } catch {
      curData = {};
    }
    const incomingData =
      body.data && typeof body.data === 'object'
        ? (body.data as Record<string, unknown>)
        : body;
    const mergedData: Record<string, unknown> = { ...curData, ...incomingData };
    if (
      curData.bio &&
      typeof curData.bio === 'object' &&
      incomingData.bio &&
      typeof incomingData.bio === 'object'
    ) {
      mergedData.bio = {
        ...(curData.bio as Record<string, unknown>),
        ...(incomingData.bio as Record<string, unknown>),
      };
    }
    const nextName =
      typeof mergedData.name === 'string' && mergedData.name.trim()
        ? mergedData.name.trim()
        : existing.name;
    const nextCat =
      mergedData.category === 'pc' ||
      mergedData.category === 'npc' ||
      mergedData.category === 'mob'
        ? mergedData.category
        : existing.category;
    const nextOwner = isFiniteNum(body.ownerId)
      ? Math.floor(body.ownerId)
      : existing.owner_id;
    const now = new Date().toISOString();

    db.prepare(
      'UPDATE characters SET owner_id = ?, category = ?, name = ?, data_json = ?, updated_at = ? WHERE id = ?'
    ).run(nextOwner, nextCat, nextName, JSON.stringify(mergedData), now, charId);

    const updated = db
      .prepare(
        'SELECT id, owner_id, category, name, data_json, created_at, updated_at FROM characters WHERE id = ?'
      )
      .get(charId) as typeof existing;
    const serialized = serializeCharacterRowSimple(updated);
    broadcastGlobalEvent({
      type: 'character:changed',
      action: 'upsert',
      characterId: charId,
    });
    res.json({ character: serialized });
  });

  router.post(
    '/characters/import-herolab',
    express.raw({ type: '*/*', limit: '25mb' }),
    (req: Request, res: Response) => {
      const campaignId = resolveCampaignId(req);
      if (!campaignId) {
        res.status(404).json({ error: 'No campaign found' });
        return;
      }
      const gmUser = getDefaultGmUser();
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.length === 0) {
        res.status(400).json({ error: 'Empty Hero Lab file upload' });
        return;
      }
      const rawCat = typeof req.query.category === 'string' ? req.query.category : 'pc';
      const category: 'pc' | 'npc' | 'mob' =
        rawCat === 'npc' || rawCat === 'mob' ? rawCat : 'pc';
      const filename =
        typeof req.query.filename === 'string' && req.query.filename.trim()
          ? req.query.filename.trim()
          : 'import.por';
      const includeMinions = req.query.includeMinions !== 'false';
      const replaceByName = req.query.replaceByName !== 'false';
      const ownerIdParam = Number(req.query.ownerId);
      const ownerId =
        Number.isFinite(ownerIdParam) && ownerIdParam > 0
          ? ownerIdParam
          : gmUser.id;

      let parsedList;
      try {
        parsedList = parseHeroLabBuffer(buf, {
          filename,
          ownerId,
          category,
          includeMinions,
          savePortraits: true,
        });
      } catch (err) {
        res.status(400).json({
          error: `Could not parse Hero Lab file: ${err instanceof Error ? err.message : String(err)}`,
        });
        return;
      }
      if (parsedList.length === 0) {
        res.status(400).json({ error: 'No Hero Lab characters found in file' });
        return;
      }

      const now = new Date().toISOString();
      const saved = [];
      let lastMasterId: number | null = null;

      for (const item of parsedList) {
        const charCat = item.isMinion ? 'npc' : category;
        const name = String(item.data.name || 'Imported Hero');
        const parentId: number | null = item.isMinion ? lastMasterId : null;
        const payloadJson = JSON.stringify({ ...item.data, category: charCat });

        let charId: number;
        const existing = replaceByName
          ? (db
              .prepare(
                `SELECT c.id FROM characters c
                 JOIN campaign_characters cc ON cc.character_id = c.id
                 WHERE cc.campaign_id = ? AND LOWER(c.name) = LOWER(?) LIMIT 1`
              )
              .get(campaignId, name) as { id: number } | undefined)
          : undefined;

        if (existing) {
          charId = existing.id;
          db.prepare(
            `UPDATE characters SET owner_id = ?, category = ?, data_json = ?, source_format = 'herolab', updated_at = ?
             WHERE id = ?`
          ).run(ownerId, charCat, payloadJson, now, charId);
          db.prepare(
            'UPDATE campaign_characters SET category = ? WHERE campaign_id = ? AND character_id = ?'
          ).run(charCat, campaignId, charId);
        } else {
          const ins = db
            .prepare(
              `INSERT INTO characters (owner_id, category, name, data_json, source_format, parent_character_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'herolab', ?, ?, ?)`
            )
            .run(ownerId, charCat, name, payloadJson, parentId, now, now);
          charId = Number(ins.lastInsertRowid);
          db.prepare(
            `INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
             VALUES (?, ?, ?, ?, ?)`
          ).run(campaignId, charId, charCat, gmUser.id, now);
        }

        if (!item.isMinion) lastMasterId = charId;

        const row = db
          .prepare(
            'SELECT id, owner_id, category, name, data_json, created_at, updated_at FROM characters WHERE id = ?'
          )
          .get(charId) as {
          id: number;
          owner_id: number | null;
          category: string;
          name: string;
          data_json: string;
          created_at: string;
          updated_at: string;
        };
        const serialized = serializeCharacterRowSimple(row);
        saved.push(serialized);
        broadcastGlobalEvent({
          type: 'character:changed',
          action: 'upsert',
          characterId: serialized.id,
        });
      }

      res.status(201).json({
        campaignId,
        characters: saved,
        importedCount: saved.length,
      });
    }
  );

  router.get('/bestiary/search', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(30, Math.max(1, Number(req.query.limit ?? 10) || 10));
    if (!q) {
      res.json({ results: [] });
      return;
    }
    const results = pf1eDb
      .prepare(
        `SELECT id, title, subcategory, summary
         FROM pf1e_rules
         WHERE LOWER(category) = 'bestiary' AND LOWER(title) LIKE LOWER(?)
         ORDER BY CASE WHEN LOWER(title) = LOWER(?) THEN 0 ELSE 1 END, LENGTH(title) ASC
         LIMIT ?`
      )
      .all(`%${q}%`, q, limit);
    res.json({ results });
  });

  router.post('/characters/import-bestiary', (req: Request, res: Response) => {
    const campaignId = resolveCampaignId(req);
    if (!campaignId) {
      res.status(404).json({ error: 'No campaign found' });
      return;
    }
    const gmUser = getDefaultGmUser();
    const body = (req.body ?? {}) as {
      ruleId?: number;
      name?: string;
      category?: 'npc' | 'mob';
    };
    const rule = body.ruleId
      ? (pf1eDb
          .prepare(
            "SELECT id, title, content_html FROM pf1e_rules WHERE id = ? LIMIT 1"
          )
          .get(body.ruleId) as { id: number; title: string; content_html: string } | undefined)
      : body.name
      ? (pf1eDb
          .prepare(
            "SELECT id, title, content_html FROM pf1e_rules WHERE LOWER(category) = 'bestiary' AND LOWER(title) LIKE LOWER(?) ORDER BY CASE WHEN LOWER(title) = LOWER(?) THEN 0 ELSE 1 END, LENGTH(title) ASC LIMIT 1"
          )
          .get(`%${body.name}%`, body.name) as
          | { id: number; title: string; content_html: string }
          | undefined)
      : undefined;

    if (!rule) {
      res.status(404).json({ error: 'Bestiary entry not found' });
      return;
    }
    const category = body.category === 'npc' ? 'npc' : 'mob';
    const parsed = parseBestiaryToCharacter({
      title: rule.title,
      contentHtml: rule.content_html,
      ruleId: rule.id,
      category,
      ownerId: gmUser.id,
    });
    const now = new Date().toISOString();
    const ins = db
      .prepare(
        `INSERT INTO characters (owner_id, category, name, data_json, source_format, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'bestiary', ?, ?)`
      )
      .run(gmUser.id, category, parsed.name, JSON.stringify(parsed), now, now);
    const charId = Number(ins.lastInsertRowid);
    db.prepare(
      `INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(campaignId, charId, category, gmUser.id, now);
    const row = db
      .prepare(
        'SELECT id, owner_id, category, name, data_json, created_at, updated_at FROM characters WHERE id = ?'
      )
      .get(charId) as {
      id: number;
      owner_id: number | null;
      category: string;
      name: string;
      data_json: string;
      created_at: string;
      updated_at: string;
    };
    const serialized = serializeCharacterRowSimple(row);
    broadcastGlobalEvent({
      type: 'character:changed',
      action: 'upsert',
      characterId: serialized.id,
    });
    res.status(201).json({ character: serialized });
  });

  app.use('/api/gm', router);
}
