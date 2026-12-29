import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deleteBlobFile, writeBlobFile } from './blobStore.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const DB_PATH = path.join(DATA_DIR, 'vtt.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_size_limit = 33554432;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'player',
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS campaign_members (
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'player',
    status TEXT NOT NULL DEFAULT 'active',
    joined_at TEXT NOT NULL,
    PRIMARY KEY (campaign_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL DEFAULT 1 REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    grid_json TEXT NOT NULL,
    camera_json TEXT NOT NULL,
    fog_json TEXT NOT NULL,
    los_json TEXT NOT NULL,
    map_blob BLOB,
    map_mime TEXT,
    fog_blob BLOB,
    paint_blob BLOB,
    paint_objects_json TEXT NOT NULL DEFAULT '[]',
    lighting_json TEXT NOT NULL DEFAULT '{"enabled":false,"ambient":"darkness"}',
    lights_json TEXT NOT NULL DEFAULT '[]',
    automations_json TEXT NOT NULL DEFAULT '[]',
    map_objects_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS maps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    blob BLOB NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    category TEXT NOT NULL DEFAULT 'pc',
    name TEXT NOT NULL,
    data_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_characters_category ON characters(category);

  CREATE TABLE IF NOT EXISTS campaign_characters (
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT 'pc',
    added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (campaign_id, character_id)
  );

  CREATE INDEX IF NOT EXISTS idx_campaign_characters_char ON campaign_characters(character_id);

  CREATE TABLE IF NOT EXISTS scene_mobs (
    scene_id INTEGER NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (scene_id, character_id)
  );

  CREATE INDEX IF NOT EXISTS idx_scene_mobs_char ON scene_mobs(character_id);

  CREATE TABLE IF NOT EXISTS tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scene_id INTEGER NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    controlled_by_json TEXT,
    x REAL NOT NULL,
    y REAL NOT NULL,
    color TEXT NOT NULL,
    label TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS walls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scene_id INTEGER NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    x1 REAL NOT NULL,
    y1 REAL NOT NULL,
    x2 REAL NOT NULL,
    y2 REAL NOT NULL,
    mx REAL,
    my REAL,
    group_id TEXT,
    open INTEGER NOT NULL DEFAULT 0,
    secret INTEGER NOT NULL DEFAULT 0,
    revealed INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL DEFAULT 1,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (campaign_id, key)
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL DEFAULT 1,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sender_name TEXT NOT NULL,
    message TEXT NOT NULL,
    roll_result TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL DEFAULT 1 REFERENCES campaigns(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    messages_json TEXT NOT NULL DEFAULT '[]',
    content_html TEXT NOT NULL DEFAULT '',
    message_count INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_chat_archives_campaign
    ON chat_archives(campaign_id, id ASC);

  CREATE TABLE IF NOT EXISTS handouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL DEFAULT 1 REFERENCES campaigns(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES handouts(id) ON DELETE CASCADE,
    node_type TEXT NOT NULL DEFAULT 'file',
    file_kind TEXT NOT NULL DEFAULT 'text',
    name TEXT NOT NULL,
    mime TEXT NOT NULL DEFAULT '',
    storage_path TEXT,
    external_url TEXT,
    text_content TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    visible_to_players INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '',
    linked_map_id INTEGER,
    linked_automation_asset_id INTEGER,
    linked_avatar_file TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_handouts_campaign_parent
    ON handouts(campaign_id, parent_id, node_type, name);

  CREATE TABLE IF NOT EXISTS automation_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL DEFAULT 1 REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'vfx',
    mime TEXT NOT NULL DEFAULT '',
    storage_path TEXT,
    external_url TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_automation_assets_campaign
    ON automation_assets(campaign_id, kind, name);

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    details_json TEXT NOT NULL,
    ip_address TEXT,
    created_at TEXT NOT NULL
  );
`);

function ensureColumn(table: string, col: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl};`);
  }
}

function migrateLegacySchema(): void {
  ensureColumn('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('sessions', 'campaign_id', 'INTEGER');
  ensureColumn('scenes', 'campaign_id', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('scenes', 'paint_blob', 'BLOB');
ensureColumn('scenes', 'map_storage_path', 'TEXT');
ensureColumn('scenes', 'fog_storage_path', 'TEXT');
ensureColumn('scenes', 'paint_storage_path', 'TEXT');
ensureColumn('maps', 'storage_path', 'TEXT');
ensureColumn('maps', 'size_bytes', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('tokens', 'rotation', 'REAL DEFAULT 0');
  ensureColumn('scenes', 'paint_objects_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(
    'scenes',
    'lighting_json',
    'TEXT NOT NULL DEFAULT \'{"enabled":false,"ambient":"darkness"}\''
  );
  ensureColumn('scenes', 'lights_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(
    'scenes',
    'combat_json',
    'TEXT NOT NULL DEFAULT \'{"started":false,"round":0,"activeKey":null,"entries":[]}\''
  );
  ensureColumn('tokens', 'avatar_url', 'TEXT');
  ensureColumn('tokens', 'avatar_x', 'REAL');
  ensureColumn('tokens', 'avatar_y', 'REAL');
  ensureColumn('tokens', 'avatar_zoom', 'REAL');
  ensureColumn('scenes', 'version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('tokens', 'version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('walls', 'secret', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('walls', 'revealed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('walls', 'version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('walls', 'mx', 'REAL');
  ensureColumn('walls', 'my', 'REAL');
  ensureColumn('walls', 'group_id', 'TEXT');
  ensureColumn('rules', 'campaign_id', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('chat_messages', 'campaign_id', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('scenes', 'map_id', 'INTEGER');
  ensureColumn('scenes', 'is_default', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tokens', 'character_id', 'INTEGER');
  ensureColumn('tokens', 'size', 'REAL');
  ensureColumn('tokens', 'vision', 'TEXT');
  ensureColumn('tokens', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tokens', 'controlled_by_json', 'TEXT');
  ensureColumn('scenes', 'automations_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('scenes', 'map_objects_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('handouts', 'tags', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('handouts', 'linked_map_id', 'INTEGER');
  ensureColumn('handouts', 'linked_automation_asset_id', 'INTEGER');
  ensureColumn('handouts', 'linked_avatar_file', 'TEXT');
  ensureColumn('characters', 'source_format', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn('characters', 'parent_character_id', 'INTEGER');

  // Backfill campaign_characters for existing campaigns/characters if empty
  const ccCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM campaign_characters')
    .get() as { cnt: number };
  if (ccCount.cnt === 0) {
    db.exec(`
      INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
      SELECT c.id, ch.id, ch.category, ch.owner_id, ch.created_at
      FROM campaigns c
      CROSS JOIN characters ch
    `);
  }

  const mapCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM maps')
    .get() as { cnt: number };
  if (mapCount.cnt === 0) {
    db.exec(`
      INSERT INTO maps (campaign_id, name, mime, blob, created_by, created_at)
      SELECT
        campaign_id,
        name,
        COALESCE(map_mime, 'image/png'),
        map_blob,
        CASE WHEN owner_id IN (SELECT id FROM users) THEN owner_id ELSE NULL END,
        updated_at
      FROM scenes
      WHERE map_blob IS NOT NULL AND campaign_id IN (SELECT id FROM campaigns)
    `);
  }
  db.exec(`
    UPDATE scenes
    SET map_id = (
      SELECT m.id FROM maps m
      WHERE m.campaign_id = scenes.campaign_id AND m.name = scenes.name
      ORDER BY m.id DESC LIMIT 1
    )
    WHERE map_id IS NULL AND map_blob IS NOT NULL
  `);

  // Migrate legacy campaign_members without campaign_id if needed
  const cmCols = db
    .prepare('PRAGMA table_info(campaign_members)')
    .all() as Array<{ name: string }>;
  if (!cmCols.some((c) => c.name === 'campaign_id')) {
    db.exec(`
      ALTER TABLE campaign_members RENAME TO campaign_members_old;
      CREATE TABLE campaign_members (
        campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'player',
        status TEXT NOT NULL DEFAULT 'active',
        joined_at TEXT NOT NULL,
        PRIMARY KEY (campaign_id, user_id)
      );
      INSERT OR IGNORE INTO campaign_members (campaign_id, user_id, role, status, joined_at)
      SELECT 1, user_id, role, status, joined_at FROM campaign_members_old;
      DROP TABLE campaign_members_old;
    `);
  }
}

migrateLegacySchema();

export function recordAuditLog(params: {
  userId: number | null;
  username: string;
  action: string;
  targetType: string;
  targetId?: string | number | null;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}): void {
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, action, target_type, target_id, details_json, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.userId,
    params.username,
    params.action,
    params.targetType,
    params.targetId != null ? String(params.targetId) : null,
    JSON.stringify(params.details ?? {}),
    params.ipAddress ?? null,
    new Date().toISOString()
  );
}

export function ensureCampaignDefaultScene(campaignId: number): void {
  const existingDefault = db
    .prepare('SELECT id FROM scenes WHERE campaign_id = ? AND is_default = 1')
    .get(campaignId);
  if (existingDefault) return;

  const campaign = db
    .prepare('SELECT name FROM campaigns WHERE id = ?')
    .get(campaignId) as { name: string } | undefined;
  const sceneName = campaign?.name?.trim() || 'Default';

  const sceneCount = db
    .prepare('SELECT COUNT(*) AS count FROM scenes WHERE campaign_id = ?')
    .get(campaignId) as { count: number };
  const makeActive = sceneCount.count === 0 ? 1 : 0;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO scenes (campaign_id, name, grid_json, camera_json, fog_json, los_json, is_active, is_default, version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`
  ).run(
    campaignId,
    sceneName,
    JSON.stringify({ size: 64, offsetX: 0, offsetY: 0, visible: true }),
    JSON.stringify({ x: 0, y: 0, zoom: 1 }),
    JSON.stringify({ enabled: false, peek: false, brushSize: 100 }),
    JSON.stringify({ enabled: false, peek: false }),
    makeActive,
    now
  );
}

export function seedCampaignDefaults(campaignId: number): void {
  const now = new Date().toISOString();

  ensureCampaignDefaultScene(campaignId);

  const ruleCount = db
    .prepare('SELECT COUNT(*) AS count FROM rules WHERE campaign_id = ?')
    .get(campaignId) as { count: number };

  if (ruleCount.count === 0) {
    const insertRule = db.prepare(
      `INSERT OR IGNORE INTO rules (campaign_id, key, title, category, value_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    insertRule.run(
      campaignId,
      'diagonal_rule',
      'Diagonal Movement',
      'movement',
      JSON.stringify({
        mode: '5-10-5',
        description: 'Pathfinder 5/10/5 alternating diagonal cost',
      }),
      now
    );
    insertRule.run(
      campaignId,
      'feet_per_square',
      'Grid Scale',
      'movement',
      JSON.stringify({
        feet: 5,
        description: 'Distance per grid square in feet',
      }),
      now
    );
    insertRule.run(
      campaignId,
      'allow_player_doors',
      'Door Interaction',
      'vision',
      JSON.stringify({
        enabled: true,
        description: 'Allow players to open and close doors',
      }),
      now
    );
  }
}

function seedDefaults(): void {
  const now = new Date().toISOString();

  // Ensure default campaign #1 exists
  const campCount = db
    .prepare('SELECT COUNT(*) AS count FROM campaigns')
    .get() as { count: number };
  let defaultCampaignId = 1;
  if (campCount.count === 0) {
    const cRes = db
      .prepare('INSERT INTO campaigns (name, created_at) VALUES (?, ?)')
      .run('Default Campaign', now);
    defaultCampaignId = Number(cRes.lastInsertRowid);
  } else {
    const first = db
      .prepare('SELECT id FROM campaigns ORDER BY id ASC LIMIT 1')
      .get() as { id: number };
    defaultCampaignId = first.id;
  }

  // Ensure default admin user exists when no users exist
  const userCount = db
    .prepare('SELECT COUNT(*) AS count FROM users')
    .get() as { count: number };
  if (userCount.count === 0) {
    const initialPassword =
      process.env.INITIAL_ADMIN_PASSWORD?.trim() ||
      crypto.randomBytes(12).toString('base64url');
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(initialPassword, salt, 64).toString('hex');
    const passwordHash = `${salt}:${derived}`;
    const uRes = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, is_admin, is_active, created_at)
         VALUES (?, ?, ?, 'gm', 1, 1, ?)`
      )
      .run('admin', 'Admin', passwordHash, now);
    const adminId = Number(uRes.lastInsertRowid);

    if (!process.env.INITIAL_ADMIN_PASSWORD?.trim()) {
      console.log(
        `[Arena VTT] Created initial admin account: username="admin" password="${initialPassword}" (set INITIAL_ADMIN_PASSWORD to override)`
      );
    }

    db.prepare(
      `INSERT OR IGNORE INTO campaign_members (campaign_id, user_id, role, status, joined_at)
       VALUES (?, ?, 'gm', 'active', ?)`
    ).run(defaultCampaignId, adminId, now);
  }

  seedCampaignDefaults(defaultCampaignId);
}

function migrateBlobsToDisk(): void {
  let migrated = 0;

  // 1. Migrate maps.blob -> data/blobs/
  const mapIds = db
    .prepare(
      `SELECT id FROM maps WHERE storage_path IS NULL AND LENGTH(blob) > 0`
    )
    .all() as Array<{ id: number }>;

  const selectMapBlob = db.prepare('SELECT id, mime, blob FROM maps WHERE id = ?');
  const updateMapPath = db.prepare(
    `UPDATE maps SET storage_path = ?, size_bytes = ?, blob = zeroblob(0) WHERE id = ?`
  );

  for (const { id } of mapIds) {
    const row = selectMapBlob.get(id) as
      | { id: number; mime: string; blob: Uint8Array }
      | undefined;
    if (!row || !row.blob || row.blob.byteLength === 0) continue;
    const fileName = writeBlobFile(`map-${row.id}`, row.mime || 'image/png', row.blob);
    updateMapPath.run(fileName, row.blob.byteLength, row.id);
    migrated++;
  }

  // 2. Migrate scenes.{map_blob, fog_blob, paint_blob} -> data/blobs/
  const sceneIds = db
    .prepare(
      `SELECT id, map_id, map_mime,
              (map_blob IS NOT NULL AND map_storage_path IS NULL) AS need_map,
              (fog_blob IS NOT NULL AND fog_storage_path IS NULL) AS need_fog,
              (paint_blob IS NOT NULL AND paint_storage_path IS NULL) AS need_paint
       FROM scenes
       WHERE (map_blob IS NOT NULL AND map_storage_path IS NULL)
          OR (fog_blob IS NOT NULL AND fog_storage_path IS NULL)
          OR (paint_blob IS NOT NULL AND paint_storage_path IS NULL)`
    )
    .all() as Array<{
    id: number;
    map_id: number | null;
    map_mime: string | null;
    need_map: number;
    need_fog: number;
    need_paint: number;
  }>;

  const getMapPath = db.prepare('SELECT storage_path FROM maps WHERE id = ?');

  for (const s of sceneIds) {
    if (s.need_map) {
      let mapPath: string | null = null;
      if (s.map_id) {
        const m = getMapPath.get(s.map_id) as { storage_path: string | null } | undefined;
        if (m?.storage_path) mapPath = m.storage_path;
      }
      if (!mapPath) {
        const row = db
          .prepare('SELECT map_blob FROM scenes WHERE id = ?')
          .get(s.id) as { map_blob: Uint8Array | null } | undefined;
        if (row?.map_blob && row.map_blob.byteLength > 0) {
          mapPath = writeBlobFile(
            `scene-map-${s.id}`,
            s.map_mime || 'image/png',
            row.map_blob
          );
        }
      }
      if (mapPath) {
        db.prepare(
          'UPDATE scenes SET map_storage_path = ?, map_blob = NULL WHERE id = ?'
        ).run(mapPath, s.id);
        migrated++;
      }
    }

    if (s.need_fog) {
      const row = db
        .prepare('SELECT fog_blob FROM scenes WHERE id = ?')
        .get(s.id) as { fog_blob: Uint8Array | null } | undefined;
      if (row?.fog_blob && row.fog_blob.byteLength > 0) {
        const fogPath = writeBlobFile(`scene-fog-${s.id}`, 'image/png', row.fog_blob);
        db.prepare(
          'UPDATE scenes SET fog_storage_path = ?, fog_blob = NULL WHERE id = ?'
        ).run(fogPath, s.id);
        migrated++;
      }
    }

    if (s.need_paint) {
      const row = db
        .prepare('SELECT paint_blob FROM scenes WHERE id = ?')
        .get(s.id) as { paint_blob: Uint8Array | null } | undefined;
      if (row?.paint_blob && row.paint_blob.byteLength > 0) {
        const paintPath = writeBlobFile(
          `scene-paint-${s.id}`,
          'image/png',
          row.paint_blob
        );
        db.prepare(
          'UPDATE scenes SET paint_storage_path = ?, paint_blob = NULL WHERE id = ?'
        ).run(paintPath, s.id);
        migrated++;
      }
    }
  }

  if (migrated > 0) {
    console.log(`[Arena VTT] Migrated ${migrated} scene/map blob(s) to data/blobs/; checkpointing WAL...`);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      // Only run synchronous VACUUM when DB is modest to avoid exceeding startup timeouts
      const dbSizeBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
      if (dbSizeBytes < 100 * 1024 * 1024) {
        db.exec('VACUUM;');
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } else {
        console.log('[Arena VTT] Run `VACUUM;` offline if you wish to reclaim freed pages from vtt.sqlite.');
      }
    } catch (err) {
      console.warn('[Arena VTT] Post-migration SQLite checkpoint warning:', err);
    }
  }
}

export function deleteBlobIfUnreferenced(storagePath: string | null | undefined): void {
  if (!storagePath) return;
  const inMaps = db
    .prepare('SELECT 1 FROM maps WHERE storage_path = ? LIMIT 1')
    .get(storagePath);
  if (inMaps) return;
  const inScenes = db
    .prepare(
      `SELECT 1 FROM scenes
       WHERE map_storage_path = ? OR fog_storage_path = ? OR paint_storage_path = ?
       LIMIT 1`
    )
    .get(storagePath, storagePath, storagePath);
  if (inScenes) return;
  deleteBlobFile(storagePath);
}

export function closeMainDb(): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore checkpoint errors on shutdown
  }
  try {
    db.close();
  } catch {
    // ignore close errors
  }
}

seedDefaults();
migrateBlobsToDisk();
