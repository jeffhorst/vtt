import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  attachUser,
  clearSession,
  createSession,
  hashPassword,
  parseCookies,
  requireAdmin,
  requireAuth,
  requireCampaignMember,
  requireGm,
  setSessionCampaign,
  verifyPassword,
  type AuthedRequest,
  type UserRole,
} from './auth.js';
import {
  closeMainDb,
  db,
  deleteBlobIfUnreferenced,
  ensureCampaignDefaultScene,
  recordAuditLog,
  seedCampaignDefaults,
} from './db.js';
import { closePf1eDb, pf1eDb } from './pf1eDb.js';
import {
  deleteBlobFile,
  resolveBlobFilePath,
  streamProtectedBlobFile,
  writeBlobFile,
} from './blobStore.js';
import { parseBestiaryToCharacter } from './bestiaryParser.js';
import { parseHeroLabBuffer } from './heroLabParser.js';
import { registerGmApi } from './gmApi.js';
import {
  attachRealtimeServer,
  broadcastDelta,
  broadcastGlobalEvent,
  broadcastSnapshotToAll,
  disconnectUserSockets,
  doesUserControlCharacterToken,
  flushAuthoritativeStateNow,
  getAuthoritativeScene,
  loadSceneFromDb,
  markBlobUpdated,
  serializeSceneForRole,
} from './gameState.js';
import {
  createRateLimiter,
  safeFetchExternal,
  sendProtectedBinary,
  validateImageMagicBytes,
  validateMapMediaMagicBytes,
} from './security.js';

const PORT = Number(process.env.PORT ?? 3001);
const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
const server = http.createServer(app);

app.use(express.json({ limit: '5mb' }));
app.use(attachUser);

const authLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  label: 'auth',
});

const uploadLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 40,
  label: 'upload',
});

const sensitiveLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  label: 'mutation',
});

function isCampaignGm(
  userId: number,
  campaignId: number,
  isAdmin = false
): boolean {
  if (isAdmin) return true;
  const row = db
    .prepare(
      `SELECT role, status FROM campaign_members
       WHERE campaign_id = ? AND user_id = ?`
    )
    .get(campaignId, userId) as { role: string; status: string } | undefined;
  return Boolean(row && row.status === 'active' && row.role === 'gm');
}

function canUserCreateCampaign(userId: number, isAdmin: boolean): boolean {
  if (isAdmin) return true;
  const u = db
    .prepare('SELECT role FROM users WHERE id = ?')
    .get(userId) as { role: string } | undefined;
  if (u?.role === 'gm') return true;
  const gmCount = db
    .prepare(
      `SELECT COUNT(*) AS count FROM campaign_members
       WHERE user_id = ? AND role = 'gm' AND status = 'active'`
    )
    .get(userId) as { count: number };
  return gmCount.count > 0;
}

// --- Health ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Dev auto-login disabled on kingmaker branch so player/GM login and campaign selection are always explicit
const DEV_AUTO_LOGIN = false;
const DEV_AUTO_CAMPAIGN =
  process.env.DEV_AUTO_CAMPAIGN?.trim() || 'Kingmaker';

// --- Auth (No self-registration; users are manually created by Admin) ---
app.get('/api/auth/me', (req: AuthedRequest, res) => {
  if (!req.user && DEV_AUTO_LOGIN) {
    const u = db
      .prepare(
        `SELECT id, username, display_name, role, is_admin, is_active
         FROM users WHERE is_admin = 1 AND is_active = 1 ORDER BY id ASC LIMIT 1`
      )
      .get() as
      | {
          id: number;
          username: string;
          display_name: string;
          role: UserRole;
          is_admin: number;
          is_active: number;
        }
      | undefined;

    const camp = db
      .prepare('SELECT id FROM campaigns WHERE name = ? LIMIT 1')
      .get(DEV_AUTO_CAMPAIGN) as { id: number } | undefined;

    if (u && camp) {
      const token = createSession(u.id, res);
      db.prepare('UPDATE sessions SET campaign_id = ? WHERE token = ?').run(
        camp.id,
        token
      );
      res.json({
        user: {
          id: u.id,
          username: u.username,
          displayName: u.display_name,
          isAdmin: Boolean(u.is_admin),
          isActive: true,
          role: 'gm' as UserRole,
          campaignId: camp.id,
          membershipStatus: 'active',
        },
      });
      return;
    }
  }
  res.json({ user: req.user ?? null });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { username, password } = req.body as {
    username?: string;
    password?: string;
  };
  const cleanUser = (username ?? '').trim().toLowerCase();
  if (!cleanUser || !password) {
    res.status(400).json({ error: 'Username and password required' });
    return;
  }

  const row = db
    .prepare(
      `SELECT id, username, display_name, password_hash, role, is_admin, is_active
       FROM users
       WHERE username = ?`
    )
    .get(cleanUser) as
    | {
        id: number;
        username: string;
        display_name: string;
        password_hash: string;
        role: UserRole;
        is_admin: number;
        is_active: number;
      }
    | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid username or password' });
    return;
  }

  if (!row.is_active) {
    res.status(403).json({ error: 'Account is disabled' });
    return;
  }

  createSession(row.id, res);
  res.json({
    user: {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      isAdmin: Boolean(row.is_admin),
      isActive: true,
      campaignId: null,
      membershipStatus: 'active',
    },
  });
});

app.post('/api/auth/logout', (req: AuthedRequest, res) => {
  if (req.user) {
    const token = parseCookies(req.headers.cookie).vtt_session;
    disconnectUserSockets(req.user.id, undefined, token);
  }
  clearSession(req, res);
  res.json({ ok: true });
});

// --- Admin Specific: User Management ---
app.get('/api/admin/users', requireAdmin, (_req, res) => {
  const memberships = db
    .prepare(
      `SELECT cm.user_id AS userId, cm.campaign_id AS campaignId,
              c.name AS campaignName, cm.role
       FROM campaign_members cm
       JOIN campaigns c ON c.id = cm.campaign_id
       WHERE cm.status = 'active'
       ORDER BY c.id ASC`
    )
    .all() as Array<{
    userId: number;
    campaignId: number;
    campaignName: string;
    role: UserRole;
  }>;

  const byUser = new Map<
    number,
    Array<{ campaignId: number; campaignName: string; role: UserRole }>
  >();
  for (const m of memberships) {
    let list = byUser.get(m.userId);
    if (!list) {
      list = [];
      byUser.set(m.userId, list);
    }
    list.push({
      campaignId: m.campaignId,
      campaignName: m.campaignName,
      role: m.role,
    });
  }

  const users = db
    .prepare(
      `SELECT id, username, display_name AS displayName, role,
              is_admin AS isAdmin, is_active AS isActive, created_at AS createdAt
       FROM users ORDER BY id ASC`
    )
    .all()
    .map((u) => {
      const row = u as {
        id: number;
        username: string;
        displayName: string;
        role: UserRole;
        isAdmin: number;
        isActive: number;
        createdAt: string;
      };
      return {
        ...row,
        isAdmin: Boolean(row.isAdmin),
        isActive: Boolean(row.isActive),
        campaigns: byUser.get(row.id) ?? [],
      };
    });
  res.json({ users });
});

app.post(
  '/api/admin/users',
  requireAdmin,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const { username, displayName, password, role, isAdmin } = req.body as {
      username?: string;
      displayName?: string;
      password?: string;
      role?: UserRole;
      isAdmin?: boolean;
    };

    const cleanUser = (username ?? '').trim().toLowerCase();
    const cleanName = (displayName ?? '').trim() || cleanUser;
    if (cleanUser.length < 2 || !password || password.length < 8) {
      res.status(400).json({
        error: 'Username (min 2 chars) and password (min 8 chars) required',
      });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(cleanUser);
    if (existing) {
      res.status(409).json({ error: 'Username already exists' });
      return;
    }

    const userRole: UserRole = role === 'gm' ? 'gm' : 'player';
    const adminFlag = isAdmin ? 1 : 0;
    const now = new Date().toISOString();

    const result = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, is_admin, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        cleanUser,
        cleanName,
        hashPassword(password),
        userRole,
        adminFlag,
        now
      );

    const newId = Number(result.lastInsertRowid);
    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'admin:user_create',
      targetType: 'user',
      targetId: newId,
      details: { username: cleanUser, role: userRole, isAdmin: Boolean(adminFlag) },
      ipAddress: req.ip,
    });

    res.status(201).json({
      user: {
        id: newId,
        username: cleanUser,
        displayName: cleanName,
        role: userRole,
        isAdmin: Boolean(adminFlag),
        isActive: true,
        createdAt: now,
      },
    });
  }
);

app.put(
  '/api/admin/users/:id',
  requireAdmin,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    const { displayName, role, isAdmin, isActive, password } = req.body as {
      displayName?: string;
      role?: UserRole;
      isAdmin?: boolean;
      isActive?: boolean;
      password?: string;
    };

    const existing = db
      .prepare('SELECT id, username FROM users WHERE id = ?')
      .get(targetId) as { id: number; username: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (displayName !== undefined) {
      db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(
        displayName.trim() || existing.username,
        targetId
      );
    }
    if (role !== undefined) {
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(
        role === 'gm' ? 'gm' : 'player',
        targetId
      );
      disconnectUserSockets(targetId);
    }
    if (isAdmin !== undefined) {
      db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(
        isAdmin ? 1 : 0,
        targetId
      );
      disconnectUserSockets(targetId);
    }
    if (isActive !== undefined) {
      db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(
        isActive ? 1 : 0,
        targetId
      );
      if (!isActive) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
        disconnectUserSockets(targetId);
      }
    }
    if (password !== undefined && password.length > 0) {
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters' });
        return;
      }
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
        hashPassword(password),
        targetId
      );
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
      disconnectUserSockets(targetId);
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'admin:user_update',
      targetType: 'user',
      targetId,
      details: { role, isAdmin, isActive, passwordReset: Boolean(password) },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  }
);

app.delete(
  '/api/admin/users/:id',
  requireAdmin,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    if (targetId === req.user!.id) {
      res.status(400).json({ error: 'Cannot delete your own admin account' });
      return;
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'admin:user_delete',
      targetType: 'user',
      targetId,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  }
);

// --- Lobby & Campaign Management ---
app.get('/api/users/directory', requireAuth, (req: AuthedRequest, res) => {
  if (!canUserCreateCampaign(req.user!.id, req.user!.isAdmin)) {
    res.status(403).json({ error: 'GM or Admin permission required' });
    return;
  }
  const users = db
    .prepare(
      `SELECT id, username, display_name AS displayName, role
       FROM users WHERE is_active = 1 ORDER BY username ASC`
    )
    .all();
  res.json({ users });
});

app.get('/api/campaigns', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const isAdmin = req.user!.isAdmin;

  // Admins see all campaigns with GM access; non-admins see only assigned campaigns
  const rows = isAdmin
    ? (db
        .prepare(
          `SELECT c.id, c.name, c.created_at AS createdAt, 'gm' AS myRole
           FROM campaigns c
           ORDER BY c.id ASC`
        )
        .all() as Array<{
        id: number;
        name: string;
        createdAt: string;
        myRole: UserRole;
      }>)
    : (db
        .prepare(
          `SELECT c.id, c.name, c.created_at AS createdAt, cm.role AS myRole
           FROM campaigns c
           JOIN campaign_members cm ON cm.campaign_id = c.id
           WHERE cm.user_id = ? AND cm.status = 'active'
           ORDER BY c.id ASC`
        )
        .all(userId) as Array<{
        id: number;
        name: string;
        createdAt: string;
        myRole: UserRole;
      }>);

  const campaigns = rows.map((c) => {
    const members =
      c.myRole === 'gm'
        ? db
            .prepare(
              `SELECT u.id AS userId, u.username, u.display_name AS displayName,
                      cm.role, cm.status
               FROM campaign_members cm
               JOIN users u ON u.id = cm.user_id
               WHERE cm.campaign_id = ?
               ORDER BY u.username ASC`
            )
            .all(c.id)
        : [];
    return {
      ...c,
      members,
    };
  });

  res.json({
    campaigns,
    canCreateCampaign: canUserCreateCampaign(userId, req.user!.isAdmin),
  });
});

app.post(
  '/api/campaigns',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    if (!canUserCreateCampaign(req.user!.id, req.user!.isAdmin)) {
      res.status(403).json({ error: 'GM permission required to create campaigns' });
      return;
    }

    const name = String((req.body as { name?: string }).name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Campaign name required' });
      return;
    }

    const now = new Date().toISOString();
    const cRes = db
      .prepare('INSERT INTO campaigns (name, created_by, created_at) VALUES (?, ?, ?)')
      .run(name, req.user!.id, now);
    const campaignId = Number(cRes.lastInsertRowid);

    db.prepare(
      `INSERT INTO campaign_members (campaign_id, user_id, role, status, joined_at)
       VALUES (?, ?, 'gm', 'active', ?)`
    ).run(campaignId, req.user!.id, now);

    seedCampaignDefaults(campaignId);

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'campaign:create',
      targetType: 'campaign',
      targetId: campaignId,
      details: { name },
      ipAddress: req.ip,
    });

    res.status(201).json({
      campaign: { id: campaignId, name, createdAt: now, myRole: 'gm' },
    });
  }
);

app.put(
  '/api/campaigns/:id',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = Number(req.params.id);
    if (!isCampaignGm(req.user!.id, campaignId, req.user!.isAdmin)) {
      res.status(403).json({ error: 'GM permission required for this campaign' });
      return;
    }
    const name = String((req.body as { name?: string }).name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Campaign name required' });
      return;
    }
    db.prepare('UPDATE campaigns SET name = ? WHERE id = ?').run(name, campaignId);
    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'campaign:rename',
      targetType: 'campaign',
      targetId: campaignId,
      details: { name },
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  }
);

app.delete(
  '/api/campaigns/:id',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = Number(req.params.id);
    if (!isCampaignGm(req.user!.id, campaignId, req.user!.isAdmin)) {
      res.status(403).json({ error: 'GM permission required for this campaign' });
      return;
    }
    db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignId);
    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'campaign:delete',
      targetType: 'campaign',
      targetId: campaignId,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  }
);

app.post(
  '/api/campaigns/:id/members',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = Number(req.params.id);
    if (!isCampaignGm(req.user!.id, campaignId, req.user!.isAdmin)) {
      res.status(403).json({ error: 'GM permission required for this campaign' });
      return;
    }
    const { userId, role } = req.body as { userId?: number; role?: UserRole };
    const targetUserId = Number(userId);
    const memberRole: UserRole = role === 'gm' ? 'gm' : 'player';

    const userRow = db
      .prepare('SELECT id, username FROM users WHERE id = ? AND is_active = 1')
      .get(targetUserId) as { id: number; username: string } | undefined;
    if (!userRow) {
      res.status(404).json({ error: 'Active user not found' });
      return;
    }

    db.prepare(
      `INSERT INTO campaign_members (campaign_id, user_id, role, status, joined_at)
       VALUES (?, ?, ?, 'active', ?)
       ON CONFLICT(campaign_id, user_id) DO UPDATE SET role = excluded.role, status = 'active'`
    ).run(campaignId, targetUserId, memberRole, new Date().toISOString());

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'campaign:assign_member',
      targetType: 'campaign',
      targetId: campaignId,
      details: { targetUser: userRow.username, role: memberRole },
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  }
);

app.delete(
  '/api/campaigns/:id/members/:userId',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = Number(req.params.id);
    const targetUserId = Number(req.params.userId);
    if (!isCampaignGm(req.user!.id, campaignId, req.user!.isAdmin)) {
      res.status(403).json({ error: 'GM permission required for this campaign' });
      return;
    }
    if (targetUserId === req.user!.id) {
      res.status(400).json({ error: 'Cannot remove yourself as GM' });
      return;
    }
    db.prepare(
      'DELETE FROM campaign_members WHERE campaign_id = ? AND user_id = ?'
    ).run(campaignId, targetUserId);
    db.prepare(
      'UPDATE sessions SET campaign_id = NULL WHERE user_id = ? AND campaign_id = ?'
    ).run(targetUserId, campaignId);

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'campaign:remove_member',
      targetType: 'campaign',
      targetId: campaignId,
      details: { targetUserId },
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  }
);

app.post('/api/campaigns/:id/enter', requireAuth, (req: AuthedRequest, res) => {
  const campaignId = Number(req.params.id);
  const campaignExists = db
    .prepare('SELECT id FROM campaigns WHERE id = ?')
    .get(campaignId);
  if (!campaignExists) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }

  if (req.user!.isAdmin) {
    ensureCampaignDefaultScene(campaignId);
    setSessionCampaign(req, campaignId);
    res.json({
      ok: true,
      campaignId,
      role: 'gm' as UserRole,
    });
    return;
  }

  const member = db
    .prepare(
      `SELECT role, status FROM campaign_members
       WHERE campaign_id = ? AND user_id = ?`
    )
    .get(campaignId, req.user!.id) as
    | { role: UserRole; status: string }
    | undefined;

  if (!member || member.status !== 'active') {
    res.status(403).json({ error: 'You are not assigned to this campaign' });
    return;
  }

  ensureCampaignDefaultScene(campaignId);
  setSessionCampaign(req, campaignId);
  res.json({
    ok: true,
    campaignId,
    role: member.role,
  });
});

app.post('/api/campaigns/leave', requireAuth, (req: AuthedRequest, res) => {
  setSessionCampaign(req, null);
  if (req.user) {
    const token = parseCookies(req.headers.cookie).vtt_session;
    disconnectUserSockets(req.user.id, undefined, token);
  }
  res.json({ ok: true });
});

// --- In-Campaign Users & Audit Logs ---
app.get('/api/users', requireCampaignMember, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name AS displayName,
              cm.role, cm.status AS membershipStatus, u.created_at AS createdAt
       FROM campaign_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.campaign_id = ?
       ORDER BY u.id ASC`
    )
    .all(req.user!.campaignId!);
  res.json({ users: rows });
});

app.get('/api/audit', requireAdmin, (_req, res) => {
  const logs = db
    .prepare(
      `SELECT id, user_id AS userId, username, action, target_type AS targetType,
              target_id AS targetId, details_json, ip_address AS ipAddress,
              created_at AS createdAt
       FROM audit_logs
       ORDER BY id DESC LIMIT 50`
    )
    .all()
    .map((r) => {
      const row = r as {
        id: number;
        userId: number | null;
        username: string;
        action: string;
        targetType: string;
        targetId: string | null;
        details_json: string;
        ipAddress: string | null;
        createdAt: string;
      };
      return {
        id: row.id,
        userId: row.userId,
        username: row.username,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        details: JSON.parse(row.details_json || '{}'),
        ipAddress: row.ipAddress,
        createdAt: row.createdAt,
      };
    });
  res.json({ logs });
});

// --- Scenes & Authoritative State (Scoped to Session Campaign) ---
app.get('/api/scenes', requireCampaignMember, (req: AuthedRequest, res) => {
  const campaignId = req.user!.campaignId!;
  flushAuthoritativeStateNow(campaignId);
  ensureCampaignDefaultScene(campaignId);
  const scenes = db
    .prepare(
      `SELECT id, name, is_active AS isActive, is_default AS isDefault,
              updated_at AS updatedAt, (map_storage_path IS NOT NULL OR map_blob IS NOT NULL) AS hasMap
       FROM scenes WHERE campaign_id = ?
       ORDER BY is_default DESC, id ASC`
    )
    .all(campaignId)
    .map((s) => {
      const row = s as {
        id: number;
        name: string;
        isActive: number;
        isDefault: number;
        updatedAt: string;
        hasMap: number;
      };
      return {
        ...row,
        isActive: Boolean(row.isActive),
        isDefault: Boolean(row.isDefault),
        hasMap: Boolean(row.hasMap),
      };
    });
  res.json({ scenes });
});

app.get(
  '/api/scenes/active',
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const scene = getAuthoritativeScene(campaignId);
    if (!scene) {
      res.status(404).json({ error: 'No scenes found' });
      return;
    }
    res.json({ scene: serializeSceneForRole(scene, req.user!.role) });
  }
);

app.post(
  '/api/scenes',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    flushAuthoritativeStateNow(campaignId);
    const { name, activate } = req.body as {
      name?: string;
      activate?: boolean;
    };
    const sceneName = (name ?? '').trim() || `Scene ${Date.now()}`;
    const now = new Date().toISOString();

    db.exec('BEGIN');
    let sceneId = 0;
    try {
      if (activate !== false) {
        db.prepare('UPDATE scenes SET is_active = 0 WHERE campaign_id = ?').run(
          campaignId
        );
      }
      const result = db
        .prepare(
          `INSERT INTO scenes (campaign_id, name, owner_id, grid_json, camera_json, fog_json, los_json, is_active, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          campaignId,
          sceneName,
          req.user!.id,
          JSON.stringify({ size: 64, offsetX: 0, offsetY: 0, visible: true }),
          JSON.stringify({ x: 0, y: 0, zoom: 1 }),
          JSON.stringify({ enabled: false, peek: false, brushSize: 100 }),
          JSON.stringify({ enabled: false, peek: false }),
          activate !== false ? 1 : 0,
          now
        );
      sceneId = Number(result.lastInsertRowid);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'scene:create',
      targetType: 'scene',
      targetId: sceneId,
      details: { campaignId, name: sceneName },
      ipAddress: req.ip,
    });

    const loaded = loadSceneFromDb(campaignId, sceneId)!;
    broadcastSnapshotToAll(campaignId);
    res
      .status(201)
      .json({ scene: serializeSceneForRole(loaded, req.user!.role) });
  }
);

app.post(
  '/api/scenes/:id/activate',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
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
      db.prepare('UPDATE scenes SET is_active = 0 WHERE campaign_id = ?').run(
        campaignId
      );
      db.prepare(
        'UPDATE scenes SET is_active = 1 WHERE id = ? AND campaign_id = ?'
      ).run(id, campaignId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'scene:activate',
      targetType: 'scene',
      targetId: id,
      details: { campaignId, name: existing.name },
      ipAddress: req.ip,
    });

    const loaded = loadSceneFromDb(campaignId, id)!;
    broadcastSnapshotToAll(campaignId);
    res.json({ scene: serializeSceneForRole(loaded, req.user!.role) });
  }
);

app.patch(
  '/api/scenes/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const { name } = req.body as { name?: string };
    const cleanName = (name ?? '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Scene name is required' });
      return;
    }

    const existing = db
      .prepare('SELECT id, name, map_id FROM scenes WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as
      | { id: number; name: string; map_id: number | null }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE scenes SET name = ?, updated_at = ? WHERE id = ? AND campaign_id = ?'
    ).run(cleanName, now, id, campaignId);

    if (existing.map_id !== null) {
      db.prepare(
        'UPDATE maps SET name = ? WHERE id = ? AND campaign_id = ?'
      ).run(cleanName, existing.map_id, campaignId);
    } else {
      db.prepare(
        'UPDATE maps SET name = ? WHERE campaign_id = ? AND name = ?'
      ).run(cleanName, campaignId, existing.name);
    }

    const active = getAuthoritativeScene(campaignId);
    if (active && active.id === id) {
      active.name = cleanName;
      active.updatedAt = now;
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'scene:rename',
      targetType: 'scene',
      targetId: id,
      details: { campaignId, name: cleanName },
      ipAddress: req.ip,
    });

    broadcastSnapshotToAll(campaignId);
    res.json({ ok: true, id, name: cleanName });
  }
);

// --- Saved Map Library ---
app.get('/api/maps', requireCampaignMember, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT id, name, mime,
              CASE WHEN size_bytes > 0 THEN size_bytes ELSE LENGTH(blob) END AS sizeBytes,
              created_at AS createdAt
       FROM maps
       WHERE campaign_id = ?
       ORDER BY id DESC`
    )
    .all(req.user!.campaignId!);
  res.json({ maps: rows });
});

app.get('/api/maps/:id', requireCampaignMember, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare('SELECT storage_path, blob, mime FROM maps WHERE id = ? AND campaign_id = ?')
    .get(id, req.user!.campaignId!) as
    | { storage_path: string | null; blob: Uint8Array | null; mime: string }
    | undefined;
  if (!row) {
    res.status(404).end();
    return;
  }
  const diskPath = resolveBlobFilePath(row.storage_path);
  if (diskPath) {
    streamProtectedBlobFile(req, res, diskPath, row.mime);
    return;
  }
  if (row.blob && row.blob.byteLength > 0) {
    sendProtectedBinary(res, row.blob, row.mime);
    return;
  }
  res.status(404).end();
});

app.post(
  '/api/maps',
  requireGm,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '250mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const body = req.body as Buffer;
    const check = validateMapMediaMagicBytes(body);
    if (!check.valid || !check.mime) {
      res
        .status(400)
        .json({ error: 'Invalid or unsupported map media file signature' });
      return;
    }

    const rawName =
      typeof req.query.name === 'string'
        ? req.query.name
        : typeof req.headers['x-map-name'] === 'string'
        ? req.headers['x-map-name']
        : '';
    const cleanName = rawName.trim() || `Map ${Date.now()}`;
    const now = new Date().toISOString();

    const storagePath = writeBlobFile('map', check.mime, body);
    const result = db
      .prepare(
        `INSERT INTO maps (campaign_id, name, mime, blob, storage_path, size_bytes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        campaignId,
        cleanName,
        check.mime,
        Buffer.alloc(0),
        storagePath,
        body.length,
        req.user!.id,
        now
      );

    const mapId = Number(result.lastInsertRowid);
    const sceneIdParam = Number(req.query.sceneId);
    if (Number.isFinite(sceneIdParam) && sceneIdParam > 0) {
      db.prepare(
        'UPDATE scenes SET map_id = ? WHERE id = ? AND campaign_id = ?'
      ).run(mapId, sceneIdParam, campaignId);
    }
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({
      map: {
        id: mapId,
        name: cleanName,
        mime: check.mime,
        sizeBytes: body.length,
        createdAt: now,
      },
    });
  }
);

app.post(
  '/api/maps/from-url',
  requireGm,
  uploadLimiter,
  async (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const { url, name } = req.body as { url?: string; name?: string };
    const cleanUrl = (url ?? '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      res.status(400).json({ error: 'URL must start with http:// or https://' });
      return;
    }

    try {
      const { buffer: buf } = await safeFetchExternal(cleanUrl, {
        maxBytes: 250 * 1024 * 1024,
        timeoutMs: 30_000,
      });
      const check = validateMapMediaMagicBytes(buf);
      if (!check.valid || !check.mime) {
        res
          .status(400)
          .json({ error: 'URL did not return a supported map image or video' });
        return;
      }

      let derivedName = (name ?? '').trim();
      if (!derivedName) {
        try {
          const parsed = new URL(cleanUrl);
          derivedName =
            parsed.pathname.split('/').filter(Boolean).pop() ||
            `URL Map ${Date.now()}`;
        } catch {
          derivedName = `URL Map ${Date.now()}`;
        }
      }

      const now = new Date().toISOString();
      const storagePath = writeBlobFile('map', check.mime, buf);
      const result = db
        .prepare(
          `INSERT INTO maps (campaign_id, name, mime, blob, storage_path, size_bytes, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          campaignId,
          derivedName,
          check.mime,
          Buffer.alloc(0),
          storagePath,
          buf.length,
          req.user!.id,
          now
        );

      const mapId = Number(result.lastInsertRowid);
      broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
      res.status(201).json({
        map: {
          id: mapId,
          name: derivedName,
          mime: check.mime,
          sizeBytes: buf.length,
          createdAt: now,
        },
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to load URL',
      });
    }
  }
);

app.post(
  '/api/scenes/:id/apply-map',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const sceneId = Number(req.params.id);
    const { mapId } = req.body as { mapId?: number };

    const mapRow = db
      .prepare('SELECT storage_path, blob, mime FROM maps WHERE id = ? AND campaign_id = ?')
      .get(Number(mapId), campaignId) as
      | { storage_path: string | null; blob: Uint8Array | null; mime: string }
      | undefined;
    if (!mapRow) {
      res.status(404).json({ error: 'Saved map not found' });
      return;
    }

    const sceneRow = db
      .prepare('SELECT id FROM scenes WHERE id = ? AND campaign_id = ?')
      .get(sceneId, campaignId);
    if (!sceneRow) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }

    let storagePath = mapRow.storage_path;
    if (!storagePath && mapRow.blob && mapRow.blob.byteLength > 0) {
      storagePath = writeBlobFile(`map-${Number(mapId)}`, mapRow.mime, mapRow.blob);
      db.prepare(
        'UPDATE maps SET storage_path = ?, size_bytes = ?, blob = zeroblob(0) WHERE id = ?'
      ).run(storagePath, mapRow.blob.byteLength, Number(mapId));
    }

    db.prepare(
      'UPDATE scenes SET map_storage_path = ?, map_blob = NULL, map_mime = ?, map_id = ?, updated_at = ? WHERE id = ?'
    ).run(storagePath, mapRow.mime, Number(mapId), new Date().toISOString(), sceneId);

    markBlobUpdated(campaignId, 'map', req.user!.id, sceneId);
    res.json({ ok: true });
  }
);

app.patch(
  '/api/maps/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const { name } = req.body as { name?: string };
    const cleanName = (name ?? '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Map name is required' });
      return;
    }

    const existing = db
      .prepare('SELECT id, name FROM maps WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as { id: number; name: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Saved map not found' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE maps SET name = ? WHERE id = ? AND campaign_id = ?').run(
      cleanName,
      id,
      campaignId
    );
    db.prepare(
      'UPDATE handouts SET name = ?, updated_at = ? WHERE linked_map_id = ? AND campaign_id = ?'
    ).run(cleanName, now, id, campaignId);
    db.prepare(
      'UPDATE scenes SET name = ?, updated_at = ? WHERE map_id = ? AND campaign_id = ?'
    ).run(cleanName, now, id, campaignId);

    const active = getAuthoritativeScene(campaignId);
    if (active) {
      const row = db
        .prepare('SELECT name FROM scenes WHERE id = ?')
        .get(active.id) as { name: string } | undefined;
      if (row) {
        active.name = row.name;
        active.updatedAt = now;
      }
    }

    broadcastSnapshotToAll(campaignId);
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ ok: true, id, name: cleanName });
  }
);

app.delete(
  '/api/maps/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const oldMap = db
      .prepare('SELECT storage_path FROM maps WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as { storage_path: string | null } | undefined;
    db.prepare('DELETE FROM maps WHERE id = ? AND campaign_id = ?').run(
      id,
      campaignId
    );
    db.prepare(
      'DELETE FROM handouts WHERE linked_map_id = ? AND campaign_id = ?'
    ).run(id, campaignId);
    if (oldMap?.storage_path) {
      deleteBlobIfUnreferenced(oldMap.storage_path);
    }
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ ok: true });
  }
);

app.delete(
  '/api/scenes/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    flushAuthoritativeStateNow(campaignId);
    const id = Number(req.params.id);
    const target = db
      .prepare(
        'SELECT id, is_default AS isDefault FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as { id: number; isDefault: number } | undefined;
    if (!target) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }
    if (target.isDefault) {
      res.status(400).json({ error: 'Cannot delete the default campaign scene' });
      return;
    }

    const count = db
      .prepare('SELECT COUNT(*) AS count FROM scenes WHERE campaign_id = ?')
      .get(campaignId) as { count: number };
    if (count.count <= 1) {
      res.status(400).json({ error: 'Cannot delete the last scene' });
      return;
    }
    db.prepare('DELETE FROM scenes WHERE id = ? AND campaign_id = ?').run(
      id,
      campaignId
    );
    const active = db
      .prepare(
        'SELECT id FROM scenes WHERE campaign_id = ? AND is_active = 1'
      )
      .get(campaignId);
    if (!active) {
      db.prepare(
        'UPDATE scenes SET is_active = 1 WHERE id = (SELECT id FROM scenes WHERE campaign_id = ? ORDER BY is_default DESC, id ASC LIMIT 1)'
      ).run(campaignId);
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'scene:delete',
      targetType: 'scene',
      targetId: id,
      details: { campaignId },
      ipAddress: req.ip,
    });

    loadSceneFromDb(campaignId);
    broadcastSnapshotToAll(campaignId);
    res.json({ ok: true });
  }
);

// --- Protected Binary Uploads & Downloads (Map, Fog, Paint) ---
app.put(
  '/api/scenes/:id/map',
  requireGm,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '250mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT id FROM scenes WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId);
    if (!existing) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }

    const body = req.body as Buffer;
    const check = validateMapMediaMagicBytes(body);
    if (!check.valid || !check.mime) {
      res
        .status(400)
        .json({ error: 'Invalid or unsupported map media file signature' });
      return;
    }

    const prevSceneMap = db
      .prepare('SELECT map_storage_path FROM scenes WHERE id = ?')
      .get(id) as { map_storage_path: string | null } | undefined;
    const mapStorage = writeBlobFile(`scene-map-${id}`, check.mime, body);
    db.prepare(
      'UPDATE scenes SET map_storage_path = ?, map_blob = NULL, map_mime = ?, updated_at = ? WHERE id = ?'
    ).run(mapStorage, check.mime, new Date().toISOString(), id);
    if (prevSceneMap?.map_storage_path && prevSceneMap.map_storage_path !== mapStorage) {
      deleteBlobIfUnreferenced(prevSceneMap.map_storage_path);
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'map:upload',
      targetType: 'scene',
      targetId: id,
      details: { mime: check.mime, bytes: body.length },
      ipAddress: req.ip,
    });

    markBlobUpdated(campaignId, 'map', req.user!.id, id);
    res.json({ ok: true, size: body.length });
  }
);

app.get(
  '/api/scenes/:id/map',
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        'SELECT map_storage_path, map_blob, map_mime FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, req.user!.campaignId!) as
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
  }
);

app.put(
  '/api/scenes/:id/fog',
  requireGm,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '25mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT id FROM scenes WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId);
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

    const prevFog = db
      .prepare('SELECT fog_storage_path FROM scenes WHERE id = ?')
      .get(id) as { fog_storage_path: string | null } | undefined;
    const fogStorage = writeBlobFile(`scene-fog-${id}`, 'image/png', body);
    db.prepare(
      'UPDATE scenes SET fog_storage_path = ?, fog_blob = NULL, updated_at = ? WHERE id = ?'
    ).run(fogStorage, new Date().toISOString(), id);
    if (prevFog?.fog_storage_path && prevFog.fog_storage_path !== fogStorage) {
      deleteBlobFile(prevFog.fog_storage_path);
    }

    markBlobUpdated(campaignId, 'fog', req.user!.id, id);
    res.json({ ok: true });
  }
);

app.get(
  '/api/scenes/:id/fog',
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        'SELECT fog_storage_path, fog_blob FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, req.user!.campaignId!) as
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
  }
);

app.put(
  '/api/scenes/:id/paint',
  requireCampaignMember,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '25mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT id FROM scenes WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId);
    if (!existing) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }

    const body = req.body as Buffer;
    const check = validateImageMagicBytes(body);
    if (!check.valid || check.mime !== 'image/png') {
      res.status(400).json({ error: 'Paint layer must be a valid PNG image' });
      return;
    }

    const prevPaint = db
      .prepare('SELECT paint_storage_path FROM scenes WHERE id = ?')
      .get(id) as { paint_storage_path: string | null } | undefined;
    const paintStorage = writeBlobFile(`scene-paint-${id}`, 'image/png', body);
    db.prepare(
      'UPDATE scenes SET paint_storage_path = ?, paint_blob = NULL, updated_at = ? WHERE id = ?'
    ).run(paintStorage, new Date().toISOString(), id);
    if (
      prevPaint?.paint_storage_path &&
      prevPaint.paint_storage_path !== paintStorage
    ) {
      deleteBlobFile(prevPaint.paint_storage_path);
    }

    markBlobUpdated(campaignId, 'paint', req.user!.id, id);
    res.json({ ok: true });
  }
);

app.get(
  '/api/scenes/:id/paint',
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        'SELECT paint_storage_path, paint_blob FROM scenes WHERE id = ? AND campaign_id = ?'
      )
      .get(id, req.user!.campaignId!) as
      | { paint_storage_path: string | null; paint_blob: Uint8Array | null }
      | undefined;

    if (!row) {
      res.status(404).end();
      return;
    }

    const diskPath = resolveBlobFilePath(row.paint_storage_path);
    if (diskPath) {
      streamProtectedBlobFile(req, res, diskPath, 'image/png');
      return;
    }
    if (row.paint_blob && row.paint_blob.byteLength > 0) {
      sendProtectedBinary(res, row.paint_blob, 'image/png');
      return;
    }
    res.status(404).end();
  }
);

// --- Rules ---
app.get('/api/rules', requireCampaignMember, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT id, key, title, category, value_json, updated_at AS updatedAt
       FROM rules WHERE campaign_id = ? ORDER BY id ASC`
    )
    .all(req.user!.campaignId!)
    .map((r) => {
      const row = r as {
        id: number;
        key: string;
        title: string;
        category: string;
        value_json: string;
        updatedAt: string;
      };
      return {
        id: row.id,
        key: row.key,
        title: row.title,
        category: row.category,
        value: JSON.parse(row.value_json),
        updatedAt: row.updatedAt,
      };
    });
  res.json({ rules: rows });
});

// --- PF1e Ruleset Storehouse (data/pf1e.sqlite) ---
function toSafeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .replace(/["'()*^:]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return tokens.map((t) => `"${t}"*`).join(' ');
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getCampaignArchiveNodes(campaignId: number | null | undefined): Array<{
  id: number;
  parentPath: string;
  nodePath: string;
  label: string;
  isFolder: boolean;
  ruleId: number;
  sortOrder: number;
  childCount: number;
}> {
  if (campaignId === null || campaignId === undefined) return [];
  const rows = db
    .prepare(
      `SELECT id, title
       FROM chat_archives
       WHERE campaign_id = ?
       ORDER BY id ASC`
    )
    .all(campaignId) as Array<{ id: number; title: string }>;

  return rows.map((r, idx) => ({
    id: -r.id,
    parentPath: 'archive',
    nodePath: `archive/${r.id}`,
    label: r.title,
    isFolder: false,
    ruleId: -r.id,
    sortOrder: idx + 1,
    childCount: 0,
  }));
}

app.get('/api/rules/pf1e/categories', requireAuth, (req: AuthedRequest, res) => {
  const categories = pf1eDb
    .prepare(
      `SELECT category, COUNT(*) AS count
       FROM pf1e_rules
       GROUP BY category
       ORDER BY category ASC`
    )
    .all() as Array<{ category: string; count: number }>;

  if (req.user?.campaignId !== null && req.user?.campaignId !== undefined) {
    const archCnt = db
      .prepare('SELECT COUNT(*) AS count FROM chat_archives WHERE campaign_id = ?')
      .get(req.user.campaignId) as { count: number };
    categories.unshift({ category: 'archive', count: archCnt.count });
  }
  res.json({ categories });
});

app.get('/api/rules/pf1e', requireAuth, (req: AuthedRequest, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const category =
    typeof req.query.category === 'string'
      ? req.query.category.trim().toLowerCase()
      : '';
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const campaignId = req.user?.campaignId ?? null;

  const searchArchives = (): Array<Record<string, unknown>> => {
    if (campaignId === null) return [];
    if (category && category !== 'archive') return [];
    const rows = (
      q
        ? db
            .prepare(
              `SELECT id, title, summary, message_count, created_at
               FROM chat_archives
               WHERE campaign_id = ? AND (title LIKE ? OR content_html LIKE ?)
               ORDER BY id DESC LIMIT ?`
            )
            .all(campaignId, `%${q}%`, `%${q}%`, limit)
        : db
            .prepare(
              `SELECT id, title, summary, message_count, created_at
               FROM chat_archives
               WHERE campaign_id = ?
               ORDER BY id DESC LIMIT ? OFFSET ?`
            )
            .all(campaignId, limit, offset)
    ) as Array<{
      id: number;
      title: string;
      summary: string;
      message_count: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: -r.id,
      slug: `archive/${r.id}`,
      title: r.title,
      category: 'archive',
      subcategory: 'Game Night',
      summary: r.summary,
      structured: {
        kind: 'chat-archive',
        archiveId: r.id,
        messageCount: r.message_count,
      },
      sourcePath: '',
      isCustom: true,
      updatedAt: r.created_at,
    }));
  };

  if (category === 'archive') {
    const archRows = searchArchives();
    res.json({ rules: archRows, total: archRows.length });
    return;
  }

  if (q) {
    const ftsQuery = toSafeFtsQuery(q);
    const archMatches = offset === 0 ? searchArchives() : [];
    if (!ftsQuery) {
      res.json({ rules: archMatches, total: archMatches.length });
      return;
    }
    const whereCat = category ? 'AND r.category = ?' : '';
    const params: Array<string | number> = [ftsQuery];
    if (category) params.push(category);

    const totalRow = pf1eDb
      .prepare(
        `SELECT COUNT(*) AS total
         FROM pf1e_rules_fts f
         JOIN pf1e_rules r ON r.id = f.rowid
         WHERE pf1e_rules_fts MATCH ? ${whereCat}`
      )
      .get(...params) as { total: number };

    const rows = pf1eDb
      .prepare(
        `SELECT r.id, r.slug, r.title, r.category, r.subcategory, r.summary,
                r.structured_json AS structuredJson, r.source_path AS sourcePath,
                r.is_custom AS isCustom, r.updated_at AS updatedAt
         FROM pf1e_rules_fts f
         JOIN pf1e_rules r ON r.id = f.rowid
         WHERE pf1e_rules_fts MATCH ? ${whereCat}
         ORDER BY bm25(pf1e_rules_fts), r.title ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset)
      .map((r) => {
        const row = r as Record<string, unknown>;
        return {
          ...row,
          isCustom: Boolean(row.isCustom),
          structured: JSON.parse((row.structuredJson as string) || '{}'),
        };
      });

    const combined = [...archMatches, ...rows].slice(0, limit);
    res.json({ rules: combined, total: totalRow.total + archMatches.length });
    return;
  }

  const whereCat = category ? 'WHERE category = ?' : '';
  const params: Array<string | number> = category ? [category] : [];
  const totalRow = pf1eDb
    .prepare(`SELECT COUNT(*) AS total FROM pf1e_rules ${whereCat}`)
    .get(...params) as { total: number };

  const rows = pf1eDb
    .prepare(
      `SELECT id, slug, title, category, subcategory, summary,
              structured_json AS structuredJson, source_path AS sourcePath,
              is_custom AS isCustom, updated_at AS updatedAt
       FROM pf1e_rules
       ${whereCat}
       ORDER BY title ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset)
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        ...row,
        isCustom: Boolean(row.isCustom),
        structured: JSON.parse((row.structuredJson as string) || '{}'),
      };
    });

  res.json({ rules: rows, total: totalRow.total });
});

app.get('/api/rules/pf1e/tree', requireAuth, (req: AuthedRequest, res) => {
  const parent =
    typeof req.query.parent === 'string' ? req.query.parent.trim() : '';
  const depth = Number(req.query.depth) || 1;
  const campaignId = req.user?.campaignId ?? null;

  if (parent === 'archive') {
    res.json({ nodes: getCampaignArchiveNodes(campaignId) });
    return;
  }

  const selectTreeStmt = pf1eDb.prepare(
    `SELECT id,
            parent_path AS parentPath,
            node_path AS nodePath,
            label,
            is_folder AS isFolder,
            rule_id AS ruleId,
            sort_order AS sortOrder,
            child_count AS childCount
     FROM pf1e_codex_nodes
     WHERE parent_path = ?
     ORDER BY sort_order ASC, label COLLATE NOCASE ASC`
  );
  const mapNodes = (rows: unknown[]): Array<Record<string, unknown>> =>
    rows.map((r) => {
      const row = r as Record<string, unknown>;
      return {
        ...row,
        isFolder: Boolean(row.isFolder),
      };
    });

  const nodes = mapNodes(selectTreeStmt.all(parent));
  if (parent === '') {
    const archiveNodes = getCampaignArchiveNodes(campaignId);
    const archiveRoot = {
      id: -1000000,
      parentPath: '',
      nodePath: 'archive',
      label: 'Archive',
      isFolder: true,
      ruleId: null,
      sortOrder: 0,
      childCount: archiveNodes.length,
    };
    nodes.unshift(archiveRoot);

    if (depth === 2) {
      const sublayers: Record<string, unknown[]> = {
        archive: archiveNodes,
      };
      for (const n of nodes) {
        const np = String(n.nodePath ?? '');
        if (np === 'archive') continue;
        sublayers[np] = mapNodes(selectTreeStmt.all(np));
      }
      res.json({ nodes, sublayers });
      return;
    }
  }
  res.json({ nodes });
});

app.get('/api/rules/pf1e/catalog/sources', requireAuth, (_req, res) => {
  const sourceBooks = pf1eDb
    .prepare(
      `SELECT source_book AS name, COUNT(*) AS count
       FROM pf1e_rules
       WHERE source_book != ''
       GROUP BY source_book
       ORDER BY count DESC, source_book ASC`
    )
    .all() as Array<{ name: string; count: number }>;

  const publishers = pf1eDb
    .prepare(
      `SELECT publisher AS name, COUNT(*) AS count
       FROM pf1e_rules
       GROUP BY publisher
       ORDER BY count DESC, publisher ASC`
    )
    .all() as Array<{ name: string; count: number }>;

  const kinds = pf1eDb
    .prepare(
      `SELECT json_extract(structured_json, '$.kind') AS name, COUNT(*) AS count
       FROM pf1e_rules
       WHERE json_extract(structured_json, '$.kind') IS NOT NULL
       GROUP BY name
       ORDER BY count DESC, name ASC`
    )
    .all() as Array<{ name: string; count: number }>;

  const tagCounts = new Map<string, number>();
  const tagRows = pf1eDb
    .prepare("SELECT tags_json FROM pf1e_rules WHERE tags_json != '[]'")
    .all() as Array<{ tags_json: string }>;
  for (const r of tagRows) {
    try {
      const arr = JSON.parse(r.tags_json) as unknown[];
      for (const t of arr) {
        const k = String(t).trim().toLowerCase();
        if (k) tagCounts.set(k, (tagCounts.get(k) ?? 0) + 1);
      }
    } catch {
      // ignore invalid json
    }
  }
  const tags = Array.from(tagCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  res.json({ sourceBooks, publishers, kinds, tags });
});

app.get('/api/rules/pf1e/catalog/:kind', requireAuth, (req: AuthedRequest, res) => {
  const kind = String(req.params.kind || '').trim().toLowerCase();
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const parseCsv = (v: unknown): string[] =>
    typeof v === 'string'
      ? v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const publishers = parseCsv(req.query.publishers);
  const includeBooks = parseCsv(req.query.includeBooks);
  const excludeBooks = parseCsv(req.query.excludeBooks);
  const includeTags = parseCsv(req.query.includeTags).map((s) => s.toLowerCase());
  const excludeTags = parseCsv(req.query.excludeTags).map((s) => s.toLowerCase());
  const limit = Math.min(2000, Math.max(1, Number(req.query.limit) || 500));

  const where: string[] = ["json_extract(structured_json, '$.kind') = ?"];
  const params: Array<string | number> = [kind];

  if (q) {
    where.push('lower(title) LIKE ?');
    params.push(`%${q}%`);
  }
  if (publishers.length > 0) {
    where.push(`publisher IN (${publishers.map(() => '?').join(',')})`);
    params.push(...publishers);
  }
  if (includeBooks.length > 0) {
    where.push(`source_book IN (${includeBooks.map(() => '?').join(',')})`);
    params.push(...includeBooks);
  }
  if (excludeBooks.length > 0) {
    where.push(`source_book NOT IN (${excludeBooks.map(() => '?').join(',')})`);
    params.push(...excludeBooks);
  }

  const rows = pf1eDb
    .prepare(
      `SELECT id, slug, title, category, subcategory, summary, source_book AS sourceBook,
              publisher, tags_json AS tagsJson, structured_json AS structuredJson
       FROM pf1e_rules
       WHERE ${where.join(' AND ')}
       ORDER BY title ASC
       LIMIT ?`
    )
    .all(...params, limit) as Array<{
    id: number;
    slug: string;
    title: string;
    category: string;
    subcategory: string;
    summary: string;
    sourceBook: string;
    publisher: string;
    tagsJson: string;
    structuredJson: string;
  }>;

  const items = [];
  for (const r of rows) {
    let tags: string[] = [];
    let structured: Record<string, unknown> = {};
    try {
      tags = JSON.parse(r.tagsJson || '[]') as string[];
    } catch {
      tags = [];
    }
    if (includeTags.length > 0 && !includeTags.some((t) => tags.includes(t))) {
      continue;
    }
    if (excludeTags.length > 0 && excludeTags.some((t) => tags.includes(t))) {
      continue;
    }
    try {
      structured = JSON.parse(r.structuredJson || '{}') as Record<string, unknown>;
    } catch {
      structured = {};
    }
    items.push({
      id: r.id,
      slug: r.slug,
      title: r.title,
      category: r.category,
      subcategory: r.subcategory,
      summary: r.summary,
      sourceBook: r.sourceBook,
      publisher: r.publisher,
      tags,
      structured,
    });
  }

  res.json({ items });
});

app.get('/api/rules/pf1e/:id', requireAuth, (req: AuthedRequest, res) => {
  const param = String(req.params.id).trim();
  const campaignId = req.user?.campaignId ?? null;

  const negMatch = param.match(/^-(\d+)$/);
  const slugArchMatch = param.match(/^archive\/(\d+)$/i);
  const archiveId = negMatch
    ? Number(negMatch[1])
    : slugArchMatch
    ? Number(slugArchMatch[1])
    : null;

  if (archiveId !== null) {
    if (campaignId === null) {
      res.status(404).json({ error: 'Archive entry not found' });
      return;
    }
    const archRow = db
      .prepare(
        `SELECT id, title, summary, content_html, message_count, created_at
         FROM chat_archives
         WHERE id = ? AND campaign_id = ?`
      )
      .get(archiveId, campaignId) as
      | {
          id: number;
          title: string;
          summary: string;
          content_html: string;
          message_count: number;
          created_at: string;
        }
      | undefined;

    if (!archRow) {
      res.status(404).json({ error: 'Archive entry not found' });
      return;
    }

    res.json({
      rule: {
        id: -archRow.id,
        slug: `archive/${archRow.id}`,
        title: archRow.title,
        category: 'archive',
        subcategory: 'Game Night',
        summary: archRow.summary,
        contentHtml: archRow.content_html,
        structured: {
          kind: 'chat-archive',
          archiveId: archRow.id,
          messageCount: archRow.message_count,
        },
        sourcePath: '',
        isCustom: true,
        createdAt: archRow.created_at,
        updatedAt: archRow.created_at,
      },
    });
    return;
  }
  const isNum = /^\d+$/.test(param);
  const selectCols = `SELECT id, slug, title, category, subcategory, summary,
                    content_html AS contentHtml, structured_json AS structuredJson,
                    source_path AS sourcePath, is_custom AS isCustom,
                    created_at AS createdAt, updated_at AS updatedAt
             FROM pf1e_rules`;
  let row = (
    isNum
      ? pf1eDb.prepare(`${selectCols} WHERE id = ?`).get(Number(param))
      : pf1eDb.prepare(`${selectCols} WHERE slug = ?`).get(param) ??
        pf1eDb.prepare(`${selectCols} WHERE slug = ?`).get(param.toLowerCase())
  ) as Record<string, unknown> | undefined;

  if (!row && !isNum) {
    const clean = param.replace(/^\/+|\/+$/g, '').toLowerCase();
    const parts = clean.split('/');
    const topCat = parts[0];
    const leaf = parts[parts.length - 1];
    if (leaf) {
      row = (pf1eDb
        .prepare(
          `${selectCols} WHERE category = ? AND (slug LIKE ? OR slug = ?) LIMIT 1`
        )
        .get(topCat, `%/${leaf}`, leaf) ??
        pf1eDb
          .prepare(`${selectCols} WHERE slug LIKE ? LIMIT 1`)
          .get(`%/${leaf}`)) as Record<string, unknown> | undefined;
    }
  }

  if (!row) {
    res.status(404).json({ error: 'PF1e rule not found' });
    return;
  }

  res.json({
    rule: {
      ...row,
      isCustom: Boolean(row.isCustom),
      structured: JSON.parse((row.structuredJson as string) || '{}'),
    },
  });
});

app.post(
  '/api/rules/pf1e',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const {
      title,
      category,
      subcategory,
      summary,
      contentHtml,
      structured,
      slug,
    } = req.body as {
      title?: string;
      category?: string;
      subcategory?: string;
      summary?: string;
      contentHtml?: string;
      structured?: Record<string, unknown>;
      slug?: string;
    };

    const cleanTitle = (title ?? '').trim();
    const cleanCategory = (category ?? 'custom').trim().toLowerCase();
    if (!cleanTitle) {
      res.status(400).json({ error: 'Rule title is required' });
      return;
    }

    const cleanSlug =
      (slug ?? '').trim() ||
      `custom/${cleanCategory}/${cleanTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}-${Date.now()}`;
    const now = new Date().toISOString();

    const result = pf1eDb
      .prepare(
        `INSERT INTO pf1e_rules (
           slug, title, category, subcategory, summary, content_html,
           structured_json, source_path, is_custom, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 1, ?, ?)`
      )
      .run(
        cleanSlug,
        cleanTitle,
        cleanCategory,
        (subcategory ?? '').trim(),
        (summary ?? '').trim(),
        contentHtml ?? '',
        JSON.stringify(structured ?? {}),
        now,
        now
      );

    const id = Number(result.lastInsertRowid);
    res.status(201).json({
      rule: {
        id,
        slug: cleanSlug,
        title: cleanTitle,
        category: cleanCategory,
        subcategory: (subcategory ?? '').trim(),
        summary: (summary ?? '').trim(),
        contentHtml: contentHtml ?? '',
        structured: structured ?? {},
        sourcePath: '',
        isCustom: true,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
);

app.patch(
  '/api/rules/pf1e/:id',
  requireAdmin,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = pf1eDb
      .prepare('SELECT * FROM pf1e_rules WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'PF1e rule not found' });
      return;
    }

    const { title, category, subcategory, summary, contentHtml, structured } =
      req.body as {
        title?: string;
        category?: string;
        subcategory?: string;
        summary?: string;
        contentHtml?: string;
        structured?: Record<string, unknown>;
      };

    const nextTitle =
      typeof title === 'string' && title.trim()
        ? title.trim()
        : (existing.title as string);
    const nextCategory =
      typeof category === 'string' && category.trim()
        ? category.trim().toLowerCase()
        : (existing.category as string);
    const nextSubcategory =
      typeof subcategory === 'string'
        ? subcategory.trim()
        : (existing.subcategory as string);
    const nextSummary =
      typeof summary === 'string' ? summary.trim() : (existing.summary as string);
    const nextHtml =
      typeof contentHtml === 'string'
        ? contentHtml
        : (existing.content_html as string);
    const nextStructuredJson =
      structured !== undefined
        ? JSON.stringify(structured)
        : (existing.structured_json as string);
    const now = new Date().toISOString();

    pf1eDb
      .prepare(
        `UPDATE pf1e_rules
         SET title = ?, category = ?, subcategory = ?, summary = ?,
             content_html = ?, structured_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextTitle,
        nextCategory,
        nextSubcategory,
        nextSummary,
        nextHtml,
        nextStructuredJson,
        now,
        id
      );

    res.json({
      rule: {
        id,
        slug: existing.slug,
        title: nextTitle,
        category: nextCategory,
        subcategory: nextSubcategory,
        summary: nextSummary,
        contentHtml: nextHtml,
        structured: JSON.parse(nextStructuredJson || '{}'),
        sourcePath: existing.source_path,
        isCustom: Boolean(existing.is_custom),
        createdAt: existing.created_at,
        updatedAt: now,
      },
    });
  }
);

app.delete(
  '/api/rules/pf1e/:id',
  requireAdmin,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    pf1eDb.prepare('DELETE FROM pf1e_rules WHERE id = ?').run(id);
    res.json({ ok: true });
  }
);

// --- Global PF1e Characters ---
function serializeCharacterRow(row: {
  id: number;
  owner_id: number | null;
  category: string;
  name: string;
  data_json: string;
  created_at: string;
  updated_at: string;
}) {
  const data = JSON.parse(row.data_json || '{}') as Record<string, unknown>;
  return {
    ...data,
    id: row.id,
    ownerId: row.owner_id,
    category: row.category,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUserActiveCampaignMember(
  user: AuthedRequest['user'],
  campaignId: number
): boolean {
  if (!user) return false;
  if (user.isAdmin) return true;
  const row = db
    .prepare(
      `SELECT 1 FROM campaign_members
       WHERE campaign_id = ? AND user_id = ? AND status = 'active' LIMIT 1`
    )
    .get(campaignId, user.id);
  return Boolean(row);
}

function canViewCharacter(
  user: AuthedRequest['user'],
  ownerId: number | null,
  category: string,
  characterId: number
): boolean {
  if (!user) return false;
  if (user.isAdmin || user.role === 'gm') return true;
  if (ownerId === user.id) return true;
  if (doesUserControlCharacterToken(user, characterId)) return true;
  if (category === 'pc' && user.campaignId !== null) {
    const linked = db
      .prepare(
        `SELECT 1 FROM campaign_characters
         WHERE campaign_id = ? AND character_id = ? LIMIT 1`
      )
      .get(user.campaignId, characterId);
    if (linked) return true;
  }
  return false;
}

function canModifyCharacter(
  user: AuthedRequest['user'],
  ownerId: number | null,
  _category: string,
  characterId?: number
): boolean {
  if (!user) return false;
  if (user.isAdmin || user.role === 'gm') return true;
  if (ownerId === user.id) return true;
  if (
    characterId !== undefined &&
    doesUserControlCharacterToken(user, characterId)
  ) {
    return true;
  }
  return false;
}

function getCampaignLinksForCharacters(): Map<
  number,
  Array<{ campaignId: number; campaignName: string; category: string }>
> {
  const rows = db
    .prepare(
      `SELECT cc.character_id AS characterId, cc.campaign_id AS campaignId,
              c.name AS campaignName, cc.category
       FROM campaign_characters cc
       JOIN campaigns c ON c.id = cc.campaign_id
       ORDER BY c.id ASC`
    )
    .all() as Array<{
    characterId: number;
    campaignId: number;
    campaignName: string;
    category: string;
  }>;
  const map = new Map<
    number,
    Array<{ campaignId: number; campaignName: string; category: string }>
  >();
  for (const r of rows) {
    if (!map.has(r.characterId)) map.set(r.characterId, []);
    map.get(r.characterId)!.push({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      category: r.category,
    });
  }
  return map;
}

app.get('/api/characters', requireAuth, (req: AuthedRequest, res) => {
  const scope = typeof req.query.scope === 'string' ? req.query.scope : '';
  const campaignId = req.user?.campaignId ?? null;
  const allLinksMap = getCampaignLinksForCharacters();
  const isAdmin = Boolean(req.user?.isAdmin);
  const allowedCampaignIds = isAdmin
    ? null
    : new Set(
        (
          db
            .prepare(
              `SELECT campaign_id FROM campaign_members
               WHERE user_id = ? AND status = 'active'`
            )
            .all(req.user!.id) as Array<{ campaign_id: number }>
        ).map((r) => r.campaign_id)
      );
  const scopedLinks = (charId: number) => {
    const list = allLinksMap.get(charId) ?? [];
    return allowedCampaignIds
      ? list.filter((c) => allowedCampaignIds.has(c.campaignId))
      : list;
  };

  if (scope === 'vault' || !campaignId) {
    const isGmOrAdmin = isAdmin || req.user?.role === 'gm';
    const rawRows = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json, created_at, updated_at
         FROM characters
         WHERE category != 'mob'
         ORDER BY category ASC, name ASC`
      )
      .all() as Array<{
      id: number;
      owner_id: number | null;
      category: string;
      name: string;
      data_json: string;
      created_at: string;
      updated_at: string;
    }>;
    const rows = isGmOrAdmin
      ? rawRows
      : rawRows.filter((r) =>
          canViewCharacter(req.user, r.owner_id, r.category, r.id)
        );
    res.json({
      characters: rows.map((r) => ({
        ...serializeCharacterRow(r),
        campaigns: scopedLinks(r.id),
      })),
    });
    return;
  }

  const sceneIdParam = Number(req.query.sceneId);
  const sceneId =
    Number.isInteger(sceneIdParam) && sceneIdParam > 0 ? sceneIdParam : null;

  const rawRows = (
    sceneId !== null
      ? db
          .prepare(
            `SELECT ch.id, ch.owner_id, cc.category, ch.name, ch.data_json, ch.created_at, ch.updated_at
             FROM campaign_characters cc
             JOIN characters ch ON ch.id = cc.character_id
             WHERE cc.campaign_id = ?
               AND (
                 cc.category != 'mob'
                 OR EXISTS (
                   SELECT 1 FROM scene_mobs sm
                   WHERE sm.scene_id = ? AND sm.character_id = ch.id
                 )
               )
             ORDER BY cc.category ASC, ch.name ASC`
          )
          .all(campaignId, sceneId)
      : db
          .prepare(
            `SELECT ch.id, ch.owner_id, cc.category, ch.name, ch.data_json, ch.created_at, ch.updated_at
             FROM campaign_characters cc
             JOIN characters ch ON ch.id = cc.character_id
             WHERE cc.campaign_id = ?
             ORDER BY cc.category ASC, ch.name ASC`
          )
          .all(campaignId)
  ) as Array<{
    id: number;
    owner_id: number | null;
    category: string;
    name: string;
    data_json: string;
    created_at: string;
    updated_at: string;
  }>;
  const rows = rawRows.filter((r) =>
    canViewCharacter(req.user, r.owner_id, r.category, r.id)
  );
  res.json({
    characters: rows.map((r) => ({
      ...serializeCharacterRow(r),
      campaigns: scopedLinks(r.id),
    })),
  });
});

app.get('/api/characters/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare(
      `SELECT id, owner_id, category, name, data_json, created_at, updated_at
       FROM characters WHERE id = ?`
    )
    .get(id) as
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
  if (!row) {
    res.status(404).json({ error: 'Character not found' });
    return;
  }
  if (!canViewCharacter(req.user, row.owner_id, row.category, row.id)) {
    res.status(403).json({ error: 'Permission denied' });
    return;
  }
  res.json({ character: serializeCharacterRow(row) });
});

app.post(
  '/api/characters',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    const category =
      body.category === 'npc' || body.category === 'mob' ? body.category : 'pc';
    const isGmOrAdmin =
      Boolean(req.user?.isAdmin) || req.user?.role === 'gm';
    if (!isGmOrAdmin && category !== 'pc') {
      res.status(403).json({ error: 'Only GMs can create NPCs or Mobs' });
      return;
    }

    const name = String(body.name ?? '').trim() || 'Unnamed Character';
    const ownerId =
      isGmOrAdmin && body.ownerId !== undefined
        ? (body.ownerId as number | null)
        : req.user!.id;
    const now = new Date().toISOString();

    const dataObj: Record<string, unknown> = { ...body, name, category, ownerId };
    delete dataObj.id;
    delete dataObj.createdAt;
    delete dataObj.updatedAt;
    delete dataObj.sceneId;

    const sceneIdRaw = Number(body.sceneId);
    const linkSceneId =
      Number.isInteger(sceneIdRaw) && sceneIdRaw > 0 ? sceneIdRaw : null;

    const result = db
      .prepare(
        `INSERT INTO characters (owner_id, category, name, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(ownerId, category, name, JSON.stringify(dataObj), now, now);

    const id = Number(result.lastInsertRowid);
    const linkCampaignId =
      typeof body.campaignId === 'number'
        ? body.campaignId
        : req.user?.campaignId ?? null;
    if (linkCampaignId && !isUserActiveCampaignMember(req.user, linkCampaignId)) {
      res.status(403).json({ error: 'Not a member of target campaign' });
      return;
    }
    if (linkCampaignId) {
      db.prepare(
        `INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(linkCampaignId, id, category, req.user!.id, now);
    }
    if (category === 'mob' && linkSceneId) {
      db.prepare(
        `INSERT OR IGNORE INTO scene_mobs (scene_id, character_id, added_at)
         VALUES (?, ?, ?)`
      ).run(linkSceneId, id, now);
    }

    const created = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json, created_at, updated_at
         FROM characters WHERE id = ?`
      )
      .get(id) as {
      id: number;
      owner_id: number | null;
      category: string;
      name: string;
      data_json: string;
      created_at: string;
      updated_at: string;
    };

    const character = serializeCharacterRow(created);
    broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId: character.id });
    res.status(201).json({ character });
  }
);

app.post(
  '/api/characters/import-bestiary',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const { ruleId, category, sceneId } = req.body as {
      ruleId?: number;
      category?: 'npc' | 'mob';
      sceneId?: number;
    };
    const sceneIdNum = Number(sceneId);
    const linkSceneId =
      Number.isInteger(sceneIdNum) && sceneIdNum > 0 ? sceneIdNum : null;
    const row = pf1eDb
      .prepare(
        'SELECT id, title, content_html AS contentHtml, structured_json AS structuredJson FROM pf1e_rules WHERE id = ?'
      )
      .get(Number(ruleId)) as
      | { id: number; title: string; contentHtml: string; structuredJson?: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Bestiary entry not found' });
      return;
    }

    const targetCat = category === 'npc' ? 'npc' : 'mob';
    const now = new Date().toISOString();

    if (targetCat === 'mob' && req.user?.campaignId && linkSceneId) {
      const existingMob = db
        .prepare(
          `SELECT ch.id, ch.owner_id, cc.category, ch.name, ch.data_json, ch.created_at, ch.updated_at
           FROM campaign_characters cc
           JOIN characters ch ON ch.id = cc.character_id
           WHERE cc.campaign_id = ? AND cc.category = 'mob' AND lower(ch.name) = lower(?)
           LIMIT 1`
        )
        .get(req.user.campaignId, row.title.trim()) as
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
      if (existingMob) {
        db.prepare(
          `INSERT OR IGNORE INTO scene_mobs (scene_id, character_id, added_at)
           VALUES (?, ?, ?)`
        ).run(linkSceneId, existingMob.id, now);
        const character = serializeCharacterRow(existingMob);
        broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId: character.id });
        res.status(200).json({ character });
        return;
      }
    }

    const baseParsed = parseBestiaryToCharacter({
      title: row.title,
      contentHtml: row.contentHtml,
      ruleId: row.id,
      category: targetCat,
      ownerId: req.user!.id,
    });

    let avatarUrl: string | null = null;
    try {
      const sj = JSON.parse(row.structuredJson || '{}') as { imageUrl?: string };
      if (sj.imageUrl) avatarUrl = sj.imageUrl;
    } catch {
      // ignore
    }
    const parsed = avatarUrl ? { ...baseParsed, avatarUrl } : baseParsed;

    const result = db
      .prepare(
        `INSERT INTO characters (owner_id, category, name, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        parsed.ownerId,
        parsed.category,
        parsed.name,
        JSON.stringify(parsed),
        now,
        now
      );

    const id = Number(result.lastInsertRowid);
    if (req.user?.campaignId) {
      db.prepare(
        `INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(req.user.campaignId, id, parsed.category, req.user.id, now);
    }
    if (targetCat === 'mob' && linkSceneId) {
      db.prepare(
        `INSERT OR IGNORE INTO scene_mobs (scene_id, character_id, added_at)
         VALUES (?, ?, ?)`
      ).run(linkSceneId, id, now);
    }
    const created = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json, created_at, updated_at
         FROM characters WHERE id = ?`
      )
      .get(id) as {
      id: number;
      owner_id: number | null;
      category: string;
      name: string;
      data_json: string;
      created_at: string;
      updated_at: string;
    };

    const character = serializeCharacterRow(created);
    broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId: character.id });
    res.status(201).json({ character });
  }
);

app.post(
  '/api/characters/:id/campaigns',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const characterId = Number(req.params.id);
    const body = req.body as { campaignId?: number; category?: string };
    const campaignId = Number(body.campaignId ?? req.user?.campaignId ?? 0);
    const category =
      body.category === 'npc' || body.category === 'mob' ? body.category : 'pc';
    if (!campaignId) {
      res.status(400).json({ error: 'campaignId is required' });
      return;
    }
    if (!isUserActiveCampaignMember(req.user, campaignId)) {
      res.status(403).json({ error: 'Not a member of target campaign' });
      return;
    }
    const existing = db
      .prepare('SELECT id, owner_id, category FROM characters WHERE id = ?')
      .get(characterId) as
      | { id: number; owner_id: number | null; category: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }
    if (!canViewCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }
    if (!canModifyCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(campaign_id, character_id) DO UPDATE SET category = excluded.category`
    ).run(campaignId, characterId, category, req.user!.id, now);
    broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId });
    res.json({ ok: true, campaignId, characterId, category });
  }
);

app.delete(
  '/api/characters/:id/campaigns/:campaignId',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const characterId = Number(req.params.id);
    const campaignId = Number(req.params.campaignId);
    const existing = db
      .prepare('SELECT id, owner_id, category FROM characters WHERE id = ?')
      .get(characterId) as
      | { id: number; owner_id: number | null; category: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }
    if (!canViewCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }
    if (!canModifyCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }
    if (!isUserActiveCampaignMember(req.user, campaignId)) {
      res.status(403).json({ error: 'Not a member of target campaign' });
      return;
    }
    db.prepare(
      'DELETE FROM campaign_characters WHERE campaign_id = ? AND character_id = ?'
    ).run(campaignId, characterId);
    broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId });
    res.json({ ok: true });
  }
);

app.post(
  '/api/characters/:id/clone',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const sourceId = Number(req.params.id);
    const body = req.body as {
      name?: string;
      category?: string;
      campaignId?: number | null;
    };
    const existing = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json
         FROM characters WHERE id = ?`
      )
      .get(sourceId) as
      | {
          id: number;
          owner_id: number | null;
          category: string;
          name: string;
          data_json: string;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }
    if (!canViewCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }

    const isGmOrAdmin =
      Boolean(req.user?.isAdmin) || req.user?.role === 'gm';
    const nextCategory =
      body.category === 'npc' || body.category === 'mob' || body.category === 'pc'
        ? isGmOrAdmin || body.category === 'pc'
          ? body.category
          : 'pc'
        : existing.category;
    const nextName =
      String(body.name ?? '').trim() || `${existing.name} (Copy)`;
    const prevData = JSON.parse(existing.data_json || '{}') as Record<
      string,
      unknown
    >;
    const nextData: Record<string, unknown> = {
      ...prevData,
      name: nextName,
      category: nextCategory,
      ownerId: req.user!.id,
    };
    delete nextData.id;
    delete nextData.createdAt;
    delete nextData.updatedAt;

    const now = new Date().toISOString();
    const ins = db
      .prepare(
        `INSERT INTO characters (owner_id, category, name, data_json, source_format, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'clone', ?, ?)`
      )
      .run(
        req.user!.id,
        nextCategory,
        nextName,
        JSON.stringify(nextData),
        now,
        now
      );
    const newId = Number(ins.lastInsertRowid);
    const targetCampaignId =
      body.campaignId === null
        ? null
        : typeof body.campaignId === 'number'
          ? body.campaignId
          : req.user?.campaignId ?? null;
    if (targetCampaignId) {
      db.prepare(
        `INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(targetCampaignId, newId, nextCategory, req.user!.id, now);
    }

    const created = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json, created_at, updated_at
         FROM characters WHERE id = ?`
      )
      .get(newId) as {
      id: number;
      owner_id: number | null;
      category: string;
      name: string;
      data_json: string;
      created_at: string;
      updated_at: string;
    };
    const character = serializeCharacterRow(created);
    broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId: character.id });
    res.status(201).json({ character });
  }
);

app.post(
  '/api/characters/import-herolab',
  requireAuth,
  sensitiveLimiter,
  express.raw({ type: '*/*', limit: '25mb' }),
  (req: AuthedRequest, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buf.length === 0) {
      res.status(400).json({ error: 'Empty Hero Lab file upload' });
      return;
    }

    const isGmOrAdmin =
      Boolean(req.user?.isAdmin) || req.user?.role === 'gm';
    const rawCat = typeof req.query.category === 'string' ? req.query.category : 'pc';
    const category: 'pc' | 'npc' | 'mob' =
      isGmOrAdmin && (rawCat === 'npc' || rawCat === 'mob') ? rawCat : 'pc';
    const filename =
      typeof req.query.filename === 'string' && req.query.filename.trim()
        ? req.query.filename.trim()
        : 'import.por';
    const includeMinions = req.query.includeMinions !== 'false';
    const rawCampaignId =
      typeof req.query.campaignId === 'string' && req.query.campaignId.trim()
        ? Number(req.query.campaignId)
        : req.user?.campaignId ?? null;
    const targetCampaignId =
      rawCampaignId && Number.isFinite(rawCampaignId) && rawCampaignId > 0
        ? rawCampaignId
        : null;
    if (targetCampaignId && !isUserActiveCampaignMember(req.user, targetCampaignId)) {
      res.status(403).json({ error: 'Not a member of target campaign' });
      return;
    }

    let parsedList;
    try {
      parsedList = parseHeroLabBuffer(buf, {
        filename,
        ownerId: req.user!.id,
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
      res.status(400).json({
        error: 'No Hero Lab character statblocks found in this file',
      });
      return;
    }

    const now = new Date().toISOString();
    const createdCharacters = [];
    let lastMasterId: number | null = null;

    for (const item of parsedList) {
      const charCat = item.isMinion ? 'npc' : category;
      const name = String(item.data.name || 'Imported Hero');
      const parentId: number | null = item.isMinion ? lastMasterId : null;
      const ins = db
        .prepare(
          `INSERT INTO characters (owner_id, category, name, data_json, source_format, parent_character_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'herolab', ?, ?, ?)`
        )
        .run(
          req.user!.id,
          charCat,
          name,
          JSON.stringify({ ...item.data, category: charCat }),
          parentId,
          now,
          now
        );
      const newId: number = Number(ins.lastInsertRowid);
      if (!item.isMinion) lastMasterId = newId;

      if (targetCampaignId) {
        db.prepare(
          `INSERT OR IGNORE INTO campaign_characters (campaign_id, character_id, category, added_by, added_at)
           VALUES (?, ?, ?, ?, ?)`
        ).run(targetCampaignId, newId, charCat, req.user!.id, now);
      }

      const row = db
        .prepare(
          `SELECT id, owner_id, category, name, data_json, created_at, updated_at
           FROM characters WHERE id = ?`
        )
        .get(newId) as {
        id: number;
        owner_id: number | null;
        category: string;
        name: string;
        data_json: string;
        created_at: string;
        updated_at: string;
      };
      const serialized = serializeCharacterRow(row);
      createdCharacters.push(serialized);
      broadcastGlobalEvent({
        type: 'character:changed',
        action: 'upsert',
        characterId: serialized.id,
      });
    }

    res.status(201).json({
      characters: createdCharacters,
      importedCount: createdCharacters.length,
    });
  }
);

app.patch(
  '/api/characters/:id',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json, created_at, updated_at
         FROM characters WHERE id = ?`
      )
      .get(id) as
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
    if (!canViewCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }
    if (
      !canModifyCharacter(
        req.user,
        existing.owner_id,
        existing.category,
        existing.id
      )
    ) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }

    const prevData = JSON.parse(existing.data_json || '{}') as Record<
      string,
      unknown
    >;
    const patch = req.body as Record<string, unknown>;
    const isGmOrAdmin =
      Boolean(req.user?.isAdmin) || req.user?.role === 'gm';
    if (!isGmOrAdmin && 'gmOverrides' in patch) {
      delete patch.gmOverrides;
    }

    const nextCategory =
      isGmOrAdmin &&
      (patch.category === 'pc' ||
        patch.category === 'npc' ||
        patch.category === 'mob')
        ? patch.category
        : existing.category;
    const nextName =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim()
        : existing.name;
    const nextOwnerId =
      isGmOrAdmin && patch.ownerId !== undefined
        ? (patch.ownerId as number | null)
        : existing.owner_id;

    const merged: Record<string, unknown> = {
      ...prevData,
      ...patch,
      name: nextName,
      category: nextCategory,
      ownerId: nextOwnerId,
    };
    delete merged.id;
    delete merged.createdAt;
    delete merged.updatedAt;

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE characters
       SET owner_id = ?, category = ?, name = ?, data_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextOwnerId, nextCategory, nextName, JSON.stringify(merged), now, id);

    const updated = db
      .prepare(
        `SELECT id, owner_id, category, name, data_json, created_at, updated_at
         FROM characters WHERE id = ?`
      )
      .get(id) as typeof existing;

    const character = serializeCharacterRow(updated);
    broadcastGlobalEvent({ type: 'character:changed', action: 'upsert', characterId: character.id });
    res.json({ character });
  }
);

app.delete(
  '/api/characters/:id',
  requireAuth,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT id, owner_id, category FROM characters WHERE id = ?')
      .get(id) as
      | { id: number; owner_id: number | null; category: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }
    if (!canViewCharacter(req.user, existing.owner_id, existing.category, existing.id)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }
    if (
      !canModifyCharacter(
        req.user,
        existing.owner_id,
        existing.category,
        existing.id
      )
    ) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }

    const sceneIdParam = Number(req.query.sceneId);
    const unlinkSceneId =
      Number.isInteger(sceneIdParam) && sceneIdParam > 0 ? sceneIdParam : null;
    if (existing.category === 'mob' && unlinkSceneId !== null) {
      db.prepare(
        'DELETE FROM scene_mobs WHERE scene_id = ? AND character_id = ?'
      ).run(unlinkSceneId, id);
      const remaining = db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM scene_mobs WHERE character_id = ?'
        )
        .get(id) as { cnt: number };
      if (remaining.cnt === 0) {
        db.prepare('DELETE FROM characters WHERE id = ?').run(id);
      }
      broadcastGlobalEvent({ type: 'character:changed', action: 'delete', id });
      res.json({ ok: true });
      return;
    }

    db.prepare('DELETE FROM characters WHERE id = ?').run(id);
    broadcastGlobalEvent({ type: 'character:changed', action: 'delete', id });
    res.json({ ok: true });
  }
);

app.put(
  '/api/rules/:key',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const key = String(req.params.key).trim();
    const { title, category, value } = req.body as {
      title?: string;
      category?: string;
      value?: Record<string, unknown>;
    };
    if (!key || !value || typeof value !== 'object') {
      res.status(400).json({ error: 'Rule key and value object required' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO rules (campaign_id, key, title, category, value_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(campaign_id, key) DO UPDATE SET
         title = excluded.title,
         category = excluded.category,
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`
    ).run(
      campaignId,
      key,
      (title ?? key).trim(),
      (category ?? 'general').trim(),
      JSON.stringify(value),
      now
    );

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'rule:update',
      targetType: 'rule',
      targetId: key,
      details: value,
      ipAddress: req.ip,
    });

    broadcastDelta(campaignId, { type: 'rule:updated', key, value }, req.user!.id);
    res.json({ ok: true, key, updatedAt: now });
  }
);

app.delete(
  '/api/rules/:key',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const key = String(req.params.key);
    db.prepare('DELETE FROM rules WHERE campaign_id = ? AND key = ?').run(
      campaignId,
      key
    );

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'rule:delete',
      targetType: 'rule',
      targetId: key,
      ipAddress: req.ip,
    });

    broadcastDelta(
      campaignId,
      { type: 'rule:updated', key, value: {} },
      req.user!.id
    );
    res.json({ ok: true });
  }
);

// --- Chat & Dice Roller ---
function evaluateDiceCommand(text: string): string | null {
  const cmd = text.trim().match(/^\/(?:roll|r)\s+(.+)$/i);
  if (!cmd) return null;

  const expr = cmd[1].replace(/\s+/g, '');
  const tokens = expr.match(/[+-]?(?:\d+d\d+|\d+)/gi);
  if (!tokens || tokens.join('') !== expr) return null;

  const parts: string[] = [];
  let total = 0;
  let hasDice = false;

  for (let idx = 0; idx < tokens.length; idx++) {
    const raw = tokens[idx];
    const sign = raw.startsWith('-') ? -1 : 1;
    const body = raw.replace(/^[+-]/, '');
    const diceMatch = body.match(/^(\d+)d(\d+)$/i);

    if (diceMatch) {
      hasDice = true;
      const count = Math.min(100, Math.max(1, Number(diceMatch[1])));
      const sides = Math.min(1000, Math.max(2, Number(diceMatch[2])));
      const rolls: number[] = [];
      let sum = 0;
      for (let i = 0; i < count; i++) {
        const val = Math.floor(Math.random() * sides) + 1;
        rolls.push(val);
        sum += val;
      }
      total += sign * sum;
      const prefix = idx === 0 ? (sign < 0 ? '-' : '') : sign < 0 ? ' - ' : ' + ';
      parts.push(`${prefix}[${rolls.join(', ')}]`);
    } else {
      const val = Number(body);
      total += sign * val;
      const prefix = idx === 0 ? (sign < 0 ? '-' : '') : sign < 0 ? ' - ' : ' + ';
      parts.push(`${prefix}${val}`);
    }
  }

  if (!hasDice) return null;
  const formattedExpr = cmd[1].trim();
  return `${formattedExpr} = ${parts.join('')} -> ${total}`;
}

app.get('/api/chat', requireCampaignMember, (req: AuthedRequest, res) => {
  const messages = db
    .prepare(
      `SELECT id, sender_name AS senderName, message, roll_result AS rollResult, created_at AS createdAt
       FROM chat_messages
       WHERE campaign_id = ?
       ORDER BY id DESC LIMIT 100`
    )
    .all(req.user!.campaignId!)
    .reverse();
  res.json({ messages });
});

app.post(
  '/api/chat',
  requireCampaignMember,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const { message, senderName } = req.body as {
      message?: string;
      senderName?: string;
    };
    const text = (message ?? '').trim().slice(0, 500);
    if (!text) {
      res.status(400).json({ error: 'Message cannot be empty' });
      return;
    }

    const isGmOrAdmin = Boolean(req.user!.isAdmin) || req.user!.role === 'gm';
    const rawSender = (senderName ?? '').trim().slice(0, 80);
    let sender = req.user!.displayName;
    if (isGmOrAdmin && rawSender) {
      sender = rawSender;
    } else if (rawSender) {
      const lowerRaw = rawSender.toLowerCase();
      const allowedNames: string[] = [req.user!.displayName];
      const ownedChars = db
        .prepare('SELECT name FROM characters WHERE owner_id = ?')
        .all(req.user!.id) as Array<{ name: string }>;
      for (const c of ownedChars) {
        if (c.name) allowedNames.push(c.name);
      }
      const activeScene = getAuthoritativeScene(campaignId);
      if (activeScene) {
        for (const t of activeScene.tokens) {
          const controls =
            t.ownerId === req.user!.id ||
            (Array.isArray(t.controlledBy) && t.controlledBy.includes(req.user!.id));
          if (controls && t.label) allowedNames.push(t.label);
        }
      }
      const matchesAllowed = allowedNames.some((n) => {
        const ln = n.trim().toLowerCase();
        return (
          ln.length > 0 &&
          (lowerRaw === ln ||
            lowerRaw.startsWith(`${ln} ·`) ||
            lowerRaw.startsWith(`${ln} (`) ||
            lowerRaw.startsWith(`${ln}:`))
        );
      });
      if (matchesAllowed) {
        sender = rawSender;
      }
    }
    const rollResult = evaluateDiceCommand(text);
    const createdAt = new Date().toISOString();

    const result = db
      .prepare(
        `INSERT INTO chat_messages (campaign_id, user_id, sender_name, message, roll_result, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(campaignId, req.user!.id, sender, text, rollResult, createdAt);

    const chatMsg = {
      id: Number(result.lastInsertRowid),
      senderName: sender,
      message: text,
      rollResult,
      createdAt,
    };

    broadcastDelta(
      campaignId,
      { type: 'chat:message', message: chatMsg },
      req.user!.id
    );
    res.status(201).json({ message: chatMsg });
  }
);

app.delete(
  '/api/chat',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    db.prepare('DELETE FROM chat_messages WHERE campaign_id = ?').run(
      campaignId
    );
    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'chat:clear',
      targetType: 'campaign',
      targetId: campaignId,
    });
    broadcastDelta(campaignId, { type: 'chat:cleared' }, req.user!.id);
    res.json({ ok: true });
  }
);

app.post(
  '/api/chat/archive',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const { title, localDate, tzOffsetMinutes } = (req.body ?? {}) as {
      title?: string;
      localDate?: string;
      tzOffsetMinutes?: number;
    };

    const messages = db
      .prepare(
        `SELECT id, sender_name AS senderName, message, roll_result AS rollResult, created_at AS createdAt
         FROM chat_messages
         WHERE campaign_id = ?
         ORDER BY id ASC`
      )
      .all(campaignId) as Array<{
      id: number;
      senderName: string;
      message: string;
      rollResult: string | null;
      createdAt: string;
    }>;

    if (messages.length === 0) {
      res.status(400).json({ error: 'No chat messages to archive' });
      return;
    }

    const existingCountRow = db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM chat_archives WHERE campaign_id = ?'
      )
      .get(campaignId) as { cnt: number };
    const sessionNum = existingCountRow.cnt + 1;

    const now = new Date();
    const dateLabel =
      typeof localDate === 'string' && localDate.trim()
        ? localDate.trim().slice(0, 64)
        : now.toISOString().slice(0, 10);

    const archiveTitle =
      typeof title === 'string' && title.trim()
        ? title.trim().slice(0, 120)
        : `Session ${sessionNum} — ${dateLabel}`;

    const formatMsgTime = (iso: string): string => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      if (typeof tzOffsetMinutes === 'number' && Number.isFinite(tzOffsetMinutes)) {
        const localMs = d.getTime() - tzOffsetMinutes * 60_000;
        const ld = new Date(localMs);
        const hh = ld.getUTCHours();
        const mm = String(ld.getUTCMinutes()).padStart(2, '0');
        const ampm = hh >= 12 ? 'PM' : 'AM';
        const h12 = hh % 12 || 12;
        return `${h12}:${mm} ${ampm}`;
      }
      return d.toISOString().slice(11, 16);
    };

    const participants = Array.from(
      new Set(messages.map((m) => m.senderName))
    );
    const rollCount = messages.filter((m) => Boolean(m.rollResult)).length;
    const activeScene = getAuthoritativeScene(campaignId);
    const scenePart = activeScene?.name
      ? ` · Scene: ${escapeHtmlText(activeScene.name)}`
      : '';

    const summary = `${messages.length} message${
      messages.length === 1 ? '' : 's'
    }${rollCount > 0 ? `, ${rollCount} roll${rollCount === 1 ? '' : 's'}` : ''} (${participants.join(', ')})`;

    const entriesHtml = messages
      .map((m) => {
        const timeStr = escapeHtmlText(formatMsgTime(m.createdAt));
        const senderStr = escapeHtmlText(m.senderName);
        const msgStr = escapeHtmlText(m.message);

        let rollHtml = '';
        if (m.rollResult) {
          const arrowIdx = m.rollResult.lastIndexOf(' -> ');
          if (arrowIdx !== -1) {
            const detail = escapeHtmlText(m.rollResult.slice(0, arrowIdx));
            const total = escapeHtmlText(m.rollResult.slice(arrowIdx + 4));
            rollHtml = `<div class="chat-roll"><span>${detail} = </span><span class="chat-roll-total">${total}</span></div>`;
          } else {
            rollHtml = `<div class="chat-roll">${escapeHtmlText(m.rollResult)}</div>`;
          }
        }

        return `<div class="chat-entry"><div class="chat-entry-header"><span class="chat-sender">${senderStr}</span><span class="chat-time">${timeStr}</span></div><div class="chat-text">${msgStr}</div>${rollHtml}</div>`;
      })
      .join('');

    const contentHtml = `<div class="lobby-subcard" style="padding:8px 10px;margin-bottom:10px;font-size:12px;color:var(--text-muted);"><div><strong style="color:var(--text-main);">${escapeHtmlText(dateLabel)}</strong>${scenePart}</div><div>${messages.length} message${messages.length === 1 ? '' : 's'}${rollCount > 0 ? ` · ${rollCount} dice roll${rollCount === 1 ? '' : 's'}` : ''} · Participants: ${escapeHtmlText(participants.join(', '))}</div></div><div class="chat-archive-log" style="display:flex;flex-direction:column;gap:6px;">${entriesHtml}</div>`;

    const createdAt = now.toISOString();
    let archiveId = 0;

    db.exec('BEGIN');
    try {
      const ins = db
        .prepare(
          `INSERT INTO chat_archives (
             campaign_id, title, summary, messages_json, content_html,
             message_count, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          campaignId,
          archiveTitle,
          summary,
          JSON.stringify(messages),
          contentHtml,
          messages.length,
          req.user!.id,
          createdAt
        );
      archiveId = Number(ins.lastInsertRowid);
      db.prepare('DELETE FROM chat_messages WHERE campaign_id = ?').run(
        campaignId
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to archive chat',
      });
      return;
    }

    recordAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'chat:archive',
      targetType: 'chat_archive',
      targetId: archiveId,
      details: { title: archiveTitle, messageCount: messages.length },
    });

    broadcastDelta(campaignId, { type: 'chat:cleared' }, req.user!.id);
    broadcastDelta(campaignId, { type: 'codex:updated' }, req.user!.id);

    res.status(201).json({
      archive: {
        id: archiveId,
        ruleId: -archiveId,
        nodePath: `archive/${archiveId}`,
        title: archiveTitle,
        summary,
        messageCount: messages.length,
        createdAt,
      },
    });
  }
);

app.patch(
  '/api/chat/archives/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const nextTitle = String((req.body as { title?: string })?.title ?? '')
      .trim()
      .slice(0, 120);
    if (!nextTitle) {
      res.status(400).json({ error: 'Title is required' });
      return;
    }
    const existing = db
      .prepare(
        'SELECT id FROM chat_archives WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId);
    if (!existing) {
      res.status(404).json({ error: 'Archive not found' });
      return;
    }
    db.prepare('UPDATE chat_archives SET title = ? WHERE id = ?').run(
      nextTitle,
      id
    );
    broadcastDelta(campaignId, { type: 'codex:updated' }, req.user!.id);
    res.json({ ok: true, id, title: nextTitle });
  }
);

app.delete(
  '/api/chat/archives/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const info = db
      .prepare('DELETE FROM chat_archives WHERE id = ? AND campaign_id = ?')
      .run(id, campaignId);
    if (!info.changes) {
      res.status(404).json({ error: 'Archive not found' });
      return;
    }
    broadcastDelta(campaignId, { type: 'codex:updated' }, req.user!.id);
    res.json({ ok: true });
  }
);

const AVATARS_DIR = path.resolve(process.cwd(), 'data', 'avatars');
fs.mkdirSync(AVATARS_DIR, { recursive: true });

app.post(
  '/api/avatars/upload',
  requireCampaignMember,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '10mb' }),
  (req: AuthedRequest, res) => {
    const body = req.body as Buffer;
    const check = validateImageMagicBytes(body);
    if (!check.valid || !check.mime) {
      res.status(400).json({ error: 'Avatar must be a valid PNG, JPEG, GIF, or WebP image' });
      return;
    }
    const ext =
      check.mime === 'image/png'
        ? 'png'
        : check.mime === 'image/jpeg'
        ? 'jpg'
        : check.mime === 'image/webp'
        ? 'webp'
        : 'gif';
    const fileName = `avatar-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    fs.writeFileSync(path.join(AVATARS_DIR, fileName), body);
    if (req.user?.campaignId) {
      broadcastDelta(req.user.campaignId, { type: 'handout:updated' }, req.user.id);
    }
    res.status(201).json({ url: `/api/avatars/${fileName}` });
  }
);

app.get('/api/avatars/:file', requireAuth, (req, res) => {
  const safeName = path.basename(String(req.params.file));
  const fullPath = path.join(AVATARS_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    res.status(404).end();
    return;
  }
  const ext = path.extname(safeName).toLowerCase();
  const mime =
    ext === '.png'
      ? 'image/png'
      : ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
      ? 'image/webp'
      : 'image/gif';
  sendProtectedBinary(res, fs.readFileSync(fullPath), mime);
});

// --- GM Journal / Unified Asset Library & Virtual File System ---
const HANDOUTS_DIR = path.resolve(process.cwd(), 'data', 'handouts');
fs.mkdirSync(HANDOUTS_DIR, { recursive: true });

type HandoutFileKind =
  | 'folder'
  | 'image'
  | 'audio'
  | 'video'
  | 'text'
  | 'log'
  | 'gdoc'
  | 'gsheet'
  | 'gslide'
  | 'pdf'
  | 'url';

interface HandoutRow {
  id: number;
  campaign_id: number;
  parent_id: number | null;
  node_type: 'folder' | 'file';
  file_kind: HandoutFileKind;
  name: string;
  mime: string;
  storage_path: string | null;
  external_url: string | null;
  text_content: string | null;
  size_bytes: number;
  visible_to_players: number;
  sort_order: number;
  tags: string;
  linked_map_id: number | null;
  linked_automation_asset_id: number | null;
  linked_avatar_file: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

function inferHandoutExtSuffix(row: HandoutRow): string {
  const srcName = row.storage_path || row.linked_avatar_file || row.name || '';
  const extMatch = srcName.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  if (extMatch) return `.${extMatch[1]}`;
  const m = (row.mime || '').toLowerCase();
  if (m === 'video/webm') return '.webm';
  if (m === 'video/mp4' || m === 'video/x-m4v') return '.mp4';
  if (m === 'image/png') return '.png';
  if (m === 'image/jpeg') return '.jpg';
  if (m === 'image/webp') return '.webp';
  if (m === 'image/gif') return '.gif';
  if (m === 'image/svg+xml') return '.svg';
  if (m === 'audio/mpeg' || m === 'audio/mp3') return '.mp3';
  if (m === 'audio/wav' || m === 'audio/x-wav') return '.wav';
  if (m === 'audio/ogg') return '.ogg';
  if (m === 'audio/mp4' || m === 'audio/x-m4a') return '.m4a';
  if (m === 'application/pdf') return '.pdf';
  return '';
}

function serializeHandoutRow(row: HandoutRow) {
  const hasLocalFile = Boolean(
    row.storage_path ||
      row.linked_map_id ||
      row.linked_avatar_file ||
      (row.linked_automation_asset_id && row.size_bytes > 0)
  );
  const extSuffix = hasLocalFile ? inferHandoutExtSuffix(row) : '';
  return {
    id: row.id,
    campaignId: row.campaign_id,
    parentId: row.parent_id,
    nodeType: row.node_type,
    fileKind: row.file_kind,
    name: row.name,
    mime: row.mime,
    fileUrl: hasLocalFile ? `/api/handouts/${row.id}/file${extSuffix}` : null,
    externalUrl: row.external_url,
    textContent: row.text_content,
    sizeBytes: row.size_bytes,
    visibleToPlayers: Boolean(row.visible_to_players),
    sortOrder: row.sort_order,
    tags: row.tags || '',
    linkedMapId: row.linked_map_id ?? null,
    linkedAutomationAssetId: row.linked_automation_asset_id ?? null,
    linkedAvatarFile: row.linked_avatar_file ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function classifyHandoutFile(
  fileName: string,
  mimeHeader = ''
): { fileKind: HandoutFileKind; mime: string; ext: string } {
  const lower = fileName.toLowerCase().trim();
  const ext = path.extname(lower).replace(/^\./, '');
  const cleanMime = mimeHeader.toLowerCase().split(';')[0].trim();

  if (ext === 'log' || lower.endsWith('.log')) {
    return { fileKind: 'log', mime: 'text/plain', ext: 'log' };
  }
  if (
    ['txt', 'md', 'markdown', 'csv', 'json', 'tsv', 'ini', 'cfg', 'yaml', 'yml'].includes(
      ext
    ) ||
    cleanMime.startsWith('text/') ||
    cleanMime === 'application/json'
  ) {
    const resolvedMime =
      ext === 'csv'
        ? 'text/csv'
        : ext === 'json'
        ? 'application/json'
        : ext === 'md' || ext === 'markdown'
        ? 'text/markdown'
        : 'text/plain';
    return { fileKind: 'text', mime: resolvedMime, ext: ext || 'txt' };
  }
  if (ext === 'pdf' || cleanMime === 'application/pdf') {
    return { fileKind: 'pdf', mime: 'application/pdf', ext: 'pdf' };
  }
  if (
    ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(ext) ||
    cleanMime.startsWith('image/')
  ) {
    const resolvedMime =
      cleanMime.startsWith('image/')
        ? cleanMime
        : ext === 'jpg' || ext === 'jpeg'
        ? 'image/jpeg'
        : ext === 'svg'
        ? 'image/svg+xml'
        : `image/${ext || 'png'}`;
    return { fileKind: 'image', mime: resolvedMime, ext: ext || 'png' };
  }
  if (
    ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'].includes(ext) ||
    cleanMime.startsWith('audio/')
  ) {
    const resolvedMime =
      cleanMime.startsWith('audio/')
        ? cleanMime
        : ext === 'mp3'
        ? 'audio/mpeg'
        : ext === 'm4a'
        ? 'audio/mp4'
        : `audio/${ext || 'mpeg'}`;
    return { fileKind: 'audio', mime: resolvedMime, ext: ext || 'mp3' };
  }
  if (
    ['mp4', 'webm', 'm4v', 'mov', 'ogv'].includes(ext) ||
    cleanMime.startsWith('video/')
  ) {
    const resolvedMime =
      cleanMime.startsWith('video/')
        ? cleanMime === 'video/x-m4v'
          ? 'video/mp4'
          : cleanMime
        : ext === 'm4v' || ext === 'mov'
        ? 'video/mp4'
        : `video/${ext || 'mp4'}`;
    return { fileKind: 'video', mime: resolvedMime, ext: ext || 'mp4' };
  }
  return {
    fileKind: 'text',
    mime: cleanMime || 'text/plain',
    ext: ext || 'txt',
  };
}

function classifyExternalUrl(rawUrl: string): {
  fileKind: HandoutFileKind;
  inferredName: string;
  isGoogleWorkspace: boolean;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      fileKind: 'url',
      inferredName: 'External Link',
      isGoogleWorkspace: false,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  if (host.includes('docs.google.com')) {
    if (pathname.includes('/document/')) {
      return {
        fileKind: 'gdoc',
        inferredName: 'Google Doc',
        isGoogleWorkspace: true,
      };
    }
    if (pathname.includes('/spreadsheets/')) {
      return {
        fileKind: 'gsheet',
        inferredName: 'Google Sheet',
        isGoogleWorkspace: true,
      };
    }
    if (pathname.includes('/presentation/')) {
      return {
        fileKind: 'gslide',
        inferredName: 'Google Slides',
        isGoogleWorkspace: true,
      };
    }
  }
  if (host.includes('drive.google.com') && pathname.includes('/file/')) {
    return {
      fileKind: 'gdoc',
      inferredName: 'Google Drive File',
      isGoogleWorkspace: true,
    };
  }

  const baseName = decodeURIComponent(path.basename(pathname) || '').trim();
  const ext = path.extname(baseName).toLowerCase().replace(/^\./, '');
  if (ext) {
    const classified = classifyHandoutFile(baseName);
    if (
      ['image', 'audio', 'video', 'log', 'pdf'].includes(classified.fileKind) ||
      ['txt', 'md', 'csv', 'json'].includes(ext)
    ) {
      return {
        fileKind: classified.fileKind,
        inferredName: baseName || host,
        isGoogleWorkspace: false,
      };
    }
  }

  return {
    fileKind: 'url',
    inferredName: baseName || host || 'Web Link',
    isGoogleWorkspace: false,
  };
}

function isHandoutVisibleToPlayer(
  targetId: number,
  byId: Map<number, HandoutRow>
): boolean {
  let cur = byId.get(targetId);
  const visited = new Set<number>();
  while (cur) {
    if (visited.has(cur.id)) return false;
    visited.add(cur.id);
    if (!cur.visible_to_players) return false;
    if (cur.parent_id === null) return true;
    cur = byId.get(cur.parent_id);
  }
  return false;
}

function getOrCreateSystemFolder(campaignId: number, folderName: string): number {
  const existing = db
    .prepare(
      `SELECT id FROM handouts
       WHERE campaign_id = ? AND parent_id IS NULL AND node_type = 'folder' AND LOWER(name) = LOWER(?)
       LIMIT 1`
    )
    .get(campaignId, folderName) as { id: number } | undefined;
  if (existing) return existing.id;

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO handouts (
        campaign_id, parent_id, node_type, file_kind, name, mime,
        visible_to_players, tags, created_by, created_at, updated_at
      ) VALUES (?, NULL, 'folder', 'folder', ?, '', 0, '', NULL, ?, ?)`
    )
    .run(campaignId, folderName, now, now);
  return Number(info.lastInsertRowid);
}

const lastJournalSyncAt = new Map<number, number>();
const JOURNAL_SYNC_TTL_MS = 15_000;

function syncCampaignAssetsToJournal(campaignId: number): void {
  const nowMs = Date.now();
  const prevMs = lastJournalSyncAt.get(campaignId) ?? 0;
  if (nowMs - prevMs < JOURNAL_SYNC_TTL_MS) {
    return;
  }
  lastJournalSyncAt.set(campaignId, nowMs);
  // 1. Clean up any dangling linked_map_id or linked_automation_asset_id rows
  db.prepare(
    `DELETE FROM handouts
     WHERE campaign_id = ? AND linked_map_id IS NOT NULL
       AND linked_map_id NOT IN (SELECT id FROM maps WHERE campaign_id = ?)`
  ).run(campaignId, campaignId);

  db.prepare(
    `DELETE FROM handouts
     WHERE campaign_id = ? AND linked_automation_asset_id IS NOT NULL
       AND linked_automation_asset_id NOT IN (SELECT id FROM automation_assets WHERE campaign_id = ?)`
  ).run(campaignId, campaignId);

  // 2. Sync saved maps into Journal
  const unindexedMaps = db
    .prepare(
      `SELECT id, name, mime, LENGTH(blob) AS sizeBytes, created_by, created_at
       FROM maps
       WHERE campaign_id = ?
         AND id NOT IN (
           SELECT linked_map_id FROM handouts
           WHERE campaign_id = ? AND linked_map_id IS NOT NULL
         )
       ORDER BY id ASC`
    )
    .all(campaignId, campaignId) as Array<{
    id: number;
    name: string;
    mime: string;
    sizeBytes: number;
    created_by: number | null;
    created_at: string;
  }>;

  if (unindexedMaps.length > 0) {
    const mapsFolderId = getOrCreateSystemFolder(campaignId, 'Maps');
    const insMap = db.prepare(
      `INSERT INTO handouts (
        campaign_id, parent_id, node_type, file_kind, name, mime,
        size_bytes, visible_to_players, tags, linked_map_id,
        created_by, created_at, updated_at
      ) VALUES (?, ?, 'file', ?, ?, ?, ?, 0, 'map', ?, ?, ?, ?)`
    );
    for (const m of unindexedMaps) {
      const kind: HandoutFileKind = m.mime.startsWith('video/') ? 'video' : 'image';
      insMap.run(
        campaignId,
        mapsFolderId,
        kind,
        m.name,
        m.mime,
        m.sizeBytes || 0,
        m.id,
        m.created_by,
        m.created_at,
        m.created_at
      );
    }
  }

  // 3. Sync automation_assets into Journal
  const unindexedAuto = db
    .prepare(
      `SELECT id, name, kind, mime, storage_path, external_url, size_bytes, created_by, created_at
       FROM automation_assets
       WHERE campaign_id = ?
         AND id NOT IN (
           SELECT linked_automation_asset_id FROM handouts
           WHERE campaign_id = ? AND linked_automation_asset_id IS NOT NULL
         )
       ORDER BY id ASC`
    )
    .all(campaignId, campaignId) as Array<{
    id: number;
    name: string;
    kind: 'vfx' | 'sfx';
    mime: string;
    storage_path: string | null;
    external_url: string | null;
    size_bytes: number;
    created_by: number | null;
    created_at: string;
  }>;

  if (unindexedAuto.length > 0) {
    const vfxFolderId = getOrCreateSystemFolder(campaignId, 'VFX & Audio');
    const insAuto = db.prepare(
      `INSERT INTO handouts (
        campaign_id, parent_id, node_type, file_kind, name, mime,
        external_url, size_bytes, visible_to_players, tags,
        linked_automation_asset_id, created_by, created_at, updated_at
      ) VALUES (?, ?, 'file', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`
    );
    for (const a of unindexedAuto) {
      const fKind: HandoutFileKind =
        a.kind === 'sfx'
          ? 'audio'
          : (a.mime || '').startsWith('video/') ||
            /\.(webm|mp4|m4v|mov|ogv)$/i.test(a.storage_path || a.external_url || '')
          ? 'video'
          : 'image';
      insAuto.run(
        campaignId,
        vfxFolderId,
        fKind,
        a.name,
        a.mime || '',
        a.external_url,
        a.size_bytes || 0,
        a.kind,
        a.id,
        a.created_by,
        a.created_at,
        a.created_at
      );
    }
  }

  // 4. Sync disk avatar files (data/avatars/*) into Journal
  try {
    const files = fs
      .readdirSync(AVATARS_DIR)
      .filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f));
    const existingAvatarRows = db
      .prepare(
        `SELECT id, linked_avatar_file FROM handouts
         WHERE campaign_id = ? AND linked_avatar_file IS NOT NULL`
      )
      .all(campaignId) as Array<{ id: number; linked_avatar_file: string }>;
    const indexedSet = new Set(existingAvatarRows.map((r) => r.linked_avatar_file));

    // Remove dangling rows whose avatar file was deleted from disk
    const fileSet = new Set(files);
    for (const row of existingAvatarRows) {
      if (!fileSet.has(row.linked_avatar_file)) {
        db.prepare('DELETE FROM handouts WHERE id = ?').run(row.id);
      }
    }

    const unindexedAvatars = files.filter((f) => !indexedSet.has(f));
    if (unindexedAvatars.length > 0) {
      const avatarsFolderId = getOrCreateSystemFolder(campaignId, 'Avatars');
      const tokenRefs = db
        .prepare(
          `SELECT label, avatar_url FROM tokens WHERE avatar_url LIKE '/api/avatars/%'`
        )
        .all() as Array<{ label: string; avatar_url: string }>;
      const charRefs = db
        .prepare(
          `SELECT name, data_json FROM characters WHERE data_json LIKE '%/api/avatars/%'`
        )
        .all() as Array<{ name: string; data_json: string }>;

      const nameByFile = new Map<string, string>();
      for (const t of tokenRefs) {
        const base = path.basename(t.avatar_url);
        if (t.label && !nameByFile.has(base)) {
          nameByFile.set(base, `${t.label} Avatar`);
        }
      }
      for (const c of charRefs) {
        try {
          const parsed = JSON.parse(c.data_json) as { avatarUrl?: string };
          if (parsed.avatarUrl) {
            const base = path.basename(parsed.avatarUrl);
            if (c.name && !nameByFile.has(base)) {
              nameByFile.set(base, `${c.name} Avatar`);
            }
          }
        } catch {
          // ignore
        }
      }

      const insAvatar = db.prepare(
        `INSERT INTO handouts (
          campaign_id, parent_id, node_type, file_kind, name, mime,
          size_bytes, visible_to_players, tags, linked_avatar_file,
          created_by, created_at, updated_at
        ) VALUES (?, ?, 'file', 'image', ?, ?, ?, 0, 'avatar', ?, NULL, ?, ?)`
      );

      for (const f of unindexedAvatars) {
        const fp = path.join(AVATARS_DIR, f);
        let size = 0;
        let mtimeIso = new Date().toISOString();
        try {
          const st = fs.statSync(fp);
          size = st.size;
          mtimeIso = st.mtime.toISOString();
        } catch {
          continue;
        }
        const ext = path.extname(f).toLowerCase();
        const mime =
          ext === '.png'
            ? 'image/png'
            : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.webp'
            ? 'image/webp'
            : 'image/gif';
        const friendlyName =
          nameByFile.get(f) || f.replace(/\.[^.]+$/, '');
        insAvatar.run(
          campaignId,
          avatarsFolderId,
          friendlyName,
          mime,
          size,
          f,
          mtimeIso,
          mtimeIso
        );
      }
    }
  } catch {
    // ignore avatar scan errors
  }
}

app.get('/api/handouts', requireCampaignMember, (req: AuthedRequest, res) => {
  const campaignId = req.user!.campaignId!;
  const isGm = req.user!.role === 'gm' || req.user!.isAdmin;
  syncCampaignAssetsToJournal(campaignId);
  const rows = db
    .prepare(
      `SELECT * FROM handouts
       WHERE campaign_id = ?
       ORDER BY CASE WHEN node_type = 'folder' THEN 0 ELSE 1 END ASC,
                sort_order ASC,
                name COLLATE NOCASE ASC,
                id ASC`
    )
    .all(campaignId) as unknown as HandoutRow[];

  if (isGm) {
    res.json({ handouts: rows.map(serializeHandoutRow) });
    return;
  }

  const byId = new Map<number, HandoutRow>();
  for (const r of rows) byId.set(r.id, r);
  const visibleRows = rows.filter((r) => isHandoutVisibleToPlayer(r.id, byId));
  res.json({ handouts: visibleRows.map(serializeHandoutRow) });
});

app.post(
  '/api/handouts/folder',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const { name, parentId, visibleToPlayers } = req.body as {
      name?: string;
      parentId?: number | null;
      visibleToPlayers?: boolean;
    };
    const cleanName = (name ?? '').trim() || 'New Folder';
    let validParentId: number | null = null;
    let defaultVis = 0;

    if (typeof parentId === 'number' && Number.isFinite(parentId)) {
      const parentRow = db
        .prepare(
          `SELECT id, visible_to_players FROM handouts
           WHERE id = ? AND campaign_id = ? AND node_type = 'folder'`
        )
        .get(parentId, campaignId) as
        | { id: number; visible_to_players: number }
        | undefined;
      if (!parentRow) {
        res.status(400).json({ error: 'Parent folder not found' });
        return;
      }
      validParentId = parentRow.id;
      defaultVis = parentRow.visible_to_players;
    }

    const vis =
      typeof visibleToPlayers === 'boolean'
        ? visibleToPlayers
          ? 1
          : 0
        : defaultVis;
    const now = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO handouts (
          campaign_id, parent_id, node_type, file_kind, name, mime,
          visible_to_players, created_by, created_at, updated_at
        ) VALUES (?, ?, 'folder', 'folder', ?, '', ?, ?, ?, ?)`
      )
      .run(campaignId, validParentId, cleanName, vis, req.user!.id, now, now);

    const created = db
      .prepare('SELECT * FROM handouts WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as HandoutRow;

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({ handout: serializeHandoutRow(created) });
  }
);

app.post(
  '/api/handouts/note',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const { name, fileKind, textContent, parentId, visibleToPlayers } =
      req.body as {
        name?: string;
        fileKind?: 'text' | 'log';
        textContent?: string;
        parentId?: number | null;
        visibleToPlayers?: boolean;
      };

    const kind: HandoutFileKind = fileKind === 'log' ? 'log' : 'text';
    const cleanName =
      (name ?? '').trim() || (kind === 'log' ? 'Session.log' : 'New Note.txt');
    const content = typeof textContent === 'string' ? textContent : '';
    const sizeBytes = Buffer.byteLength(content, 'utf8');

    let validParentId: number | null = null;
    if (typeof parentId === 'number' && Number.isFinite(parentId)) {
      const parentRow = db
        .prepare(
          `SELECT id FROM handouts
           WHERE id = ? AND campaign_id = ? AND node_type = 'folder'`
        )
        .get(parentId, campaignId) as { id: number } | undefined;
      if (parentRow) validParentId = parentRow.id;
    }

    const vis = visibleToPlayers ? 1 : 0;
    const now = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO handouts (
          campaign_id, parent_id, node_type, file_kind, name, mime,
          text_content, size_bytes, visible_to_players, created_by, created_at, updated_at
        ) VALUES (?, ?, 'file', ?, ?, 'text/plain', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        campaignId,
        validParentId,
        kind,
        cleanName,
        content,
        sizeBytes,
        vis,
        req.user!.id,
        now,
        now
      );

    const created = db
      .prepare('SELECT * FROM handouts WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as HandoutRow;

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({ handout: serializeHandoutRow(created) });
  }
);

app.post(
  '/api/handouts/url',
  requireGm,
  uploadLimiter,
  async (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const {
      url: rawUrl,
      name,
      parentId,
      visibleToPlayers,
      fileKind: explicitKind,
      downloadToServer,
    } = req.body as {
      url?: string;
      name?: string;
      parentId?: number | null;
      visibleToPlayers?: boolean;
      fileKind?: HandoutFileKind;
      downloadToServer?: boolean;
    };

    const cleanUrl = (rawUrl ?? '').trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      res.status(400).json({ error: 'A valid http:// or https:// URL is required' });
      return;
    }

    let validParentId: number | null = null;
    if (typeof parentId === 'number' && Number.isFinite(parentId)) {
      const parentRow = db
        .prepare(
          `SELECT id FROM handouts
           WHERE id = ? AND campaign_id = ? AND node_type = 'folder'`
        )
        .get(parentId, campaignId) as { id: number } | undefined;
      if (parentRow) validParentId = parentRow.id;
    }

    const classified = classifyExternalUrl(cleanUrl);
    let finalKind: HandoutFileKind =
      explicitKind && explicitKind !== 'folder'
        ? explicitKind
        : classified.fileKind;
    let finalName = (name ?? '').trim() || classified.inferredName;
    let finalMime = '';
    let storagePath: string | null = null;
    let textContent: string | null = null;
    let sizeBytes = 0;

    const shouldTryDownload =
      Boolean(downloadToServer) && !classified.isGoogleWorkspace;

    if (shouldTryDownload) {
      try {
        const { buffer: buf, contentType } = await safeFetchExternal(cleanUrl, {
          maxBytes: 50 * 1024 * 1024,
          timeoutMs: 15_000,
        });
        sizeBytes = buf.length;
        const fileMeta = classifyHandoutFile(finalName, contentType);
        if (!explicitKind) {
          finalKind = fileMeta.fileKind;
        }
        finalMime = fileMeta.mime;

        if (
          (finalKind === 'text' || finalKind === 'log') &&
          buf.length <= 5 * 1024 * 1024
        ) {
          textContent = buf.toString('utf8');
        } else {
          const diskName = `handout-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 8)}.${fileMeta.ext}`;
          fs.writeFileSync(path.join(HANDOUTS_DIR, diskName), buf);
          storagePath = diskName;
        }
      } catch {
        // Fall back to external_url reference if download fails
      }
    }

    const vis = visibleToPlayers ? 1 : 0;
    const now = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO handouts (
          campaign_id, parent_id, node_type, file_kind, name, mime,
          storage_path, external_url, text_content, size_bytes,
          visible_to_players, created_by, created_at, updated_at
        ) VALUES (?, ?, 'file', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        campaignId,
        validParentId,
        finalKind,
        finalName,
        finalMime,
        storagePath,
        cleanUrl,
        textContent,
        sizeBytes,
        vis,
        req.user!.id,
        now,
        now
      );

    const created = db
      .prepare('SELECT * FROM handouts WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as HandoutRow;

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({ handout: serializeHandoutRow(created) });
  }
);

app.post(
  '/api/handouts/upload',
  requireGm,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '250mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: 'Empty file upload' });
      return;
    }

    const rawName = String(req.query.name ?? 'Uploaded File').trim() || 'Uploaded File';
    const rawParentId = req.query.parentId ? Number(req.query.parentId) : null;
    const vis = req.query.visibleToPlayers === 'true' ? 1 : 0;
    const contentType = String(req.headers['content-type'] ?? '');

    let validParentId: number | null = null;
    if (rawParentId !== null && Number.isFinite(rawParentId)) {
      const parentRow = db
        .prepare(
          `SELECT id FROM handouts
           WHERE id = ? AND campaign_id = ? AND node_type = 'folder'`
        )
        .get(rawParentId, campaignId) as { id: number } | undefined;
      if (parentRow) validParentId = parentRow.id;
    }

    const meta = classifyHandoutFile(rawName, contentType);
    let storagePath: string | null = null;
    let textContent: string | null = null;

    if (
      (meta.fileKind === 'text' || meta.fileKind === 'log') &&
      body.length <= 5 * 1024 * 1024
    ) {
      textContent = body.toString('utf8');
    } else {
      const safeExt = meta.ext.replace(/[^a-z0-9]/gi, '') || 'bin';
      const diskName = `handout-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${safeExt}`;
      fs.writeFileSync(path.join(HANDOUTS_DIR, diskName), body);
      storagePath = diskName;
    }

    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO handouts (
          campaign_id, parent_id, node_type, file_kind, name, mime,
          storage_path, text_content, size_bytes, visible_to_players,
          created_by, created_at, updated_at
        ) VALUES (?, ?, 'file', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        campaignId,
        validParentId,
        meta.fileKind,
        rawName,
        meta.mime,
        storagePath,
        textContent,
        body.length,
        vis,
        req.user!.id,
        now,
        now
      );

    const created = db
      .prepare('SELECT * FROM handouts WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as HandoutRow;

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({ handout: serializeHandoutRow(created) });
  }
);

app.get(
  ['/api/handouts/:id/file', '/api/handouts/:id/file.:ext'],
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);

    const target = db
      .prepare('SELECT * FROM handouts WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as unknown as HandoutRow | undefined;

    if (!target) {
      res.status(404).end();
      return;
    }

    const isGm = Boolean(req.user!.isAdmin) || req.user!.role === 'gm';
    if (!isGm) {
      const allRows = db
        .prepare('SELECT id, parent_id, visible_to_players FROM handouts WHERE campaign_id = ?')
        .all(campaignId) as unknown as HandoutRow[];
      const byId = new Map<number, HandoutRow>();
      for (const r of allRows) byId.set(r.id, r);
      if (!isHandoutVisibleToPlayer(target.id, byId)) {
        res.status(403).end();
        return;
      }
    }

    let fullPath: string | null = null;
    let mime = target.mime || 'application/octet-stream';
    let inMemoryBlob: Buffer | null = null;

    if (target.storage_path) {
      fullPath = path.join(HANDOUTS_DIR, path.basename(target.storage_path));
    } else if (target.linked_automation_asset_id) {
      const assetRow = db
        .prepare(
          'SELECT storage_path, mime, external_url FROM automation_assets WHERE id = ? AND campaign_id = ?'
        )
        .get(target.linked_automation_asset_id, campaignId) as
        | {
            storage_path: string | null;
            mime: string;
            external_url: string | null;
          }
        | undefined;
      if (assetRow?.storage_path) {
        fullPath = path.join(
          AUTOMATION_ASSETS_DIR,
          path.basename(assetRow.storage_path)
        );
        if (assetRow.mime) mime = assetRow.mime;
      } else if (assetRow?.external_url) {
        if (/^https?:\/\//i.test(assetRow.external_url.trim())) {
          res.redirect(assetRow.external_url.trim());
        } else {
          res.status(400).end();
        }
        return;
      }
    } else if (target.linked_avatar_file) {
      fullPath = path.join(
        AVATARS_DIR,
        path.basename(target.linked_avatar_file)
      );
    } else if (target.linked_map_id) {
      const mapRow = db
        .prepare(
          'SELECT storage_path, blob, mime FROM maps WHERE id = ? AND campaign_id = ?'
        )
        .get(target.linked_map_id, campaignId) as
        | { storage_path: string | null; blob: Uint8Array | null; mime: string }
        | undefined;
      if (mapRow) {
        if (mapRow.mime) mime = mapRow.mime;
        const diskPath = resolveBlobFilePath(mapRow.storage_path);
        if (diskPath) {
          fullPath = diskPath;
        } else if (mapRow.blob && mapRow.blob.byteLength > 0) {
          inMemoryBlob = Buffer.from(mapRow.blob);
        }
      }
    }

    if (inMemoryBlob) {
      const total = inMemoryBlob.length;
      const range = req.headers.range;
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
        if (
          Number.isNaN(start) ||
          Number.isNaN(end) ||
          start >= total ||
          end >= total ||
          start > end
        ) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        res.end(inMemoryBlob.subarray(start, end + 1));
        return;
      }

      res.setHeader('Content-Length', String(total));
      res.end(inMemoryBlob);
      return;
    }

    if (!fullPath || !fs.existsSync(fullPath)) {
      if (target.external_url) {
        if (/^https?:\/\//i.test(target.external_url.trim())) {
          res.redirect(target.external_url.trim());
        } else {
          res.status(400).end();
        }
        return;
      }
      res.status(404).end();
      return;
    }

    const stat = fs.statSync(fullPath);
    const total = stat.size;
    const range = req.headers.range;
    const isPdf = /^application\/pdf/i.test(mime);
    const isSvg = /^image\/svg\+xml/i.test(mime);
    const safeMime = /^(?:text\/html|application\/xhtml\+xml)/i.test(mime)
      ? 'application/octet-stream'
      : mime;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', safeMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (isSvg) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; sandbox"
      );
    } else if (!isPdf) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        start >= total ||
        end >= total ||
        start > end
      ) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(fullPath).pipe(res);
  }
);

const VALID_HANDOUT_FILE_KINDS = new Set<HandoutFileKind>([
  'folder',
  'image',
  'audio',
  'video',
  'text',
  'log',
  'gdoc',
  'gsheet',
  'gslide',
  'pdf',
  'url',
]);

app.patch(
  '/api/handouts/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT * FROM handouts WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as unknown as HandoutRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Journal entry not found' });
      return;
    }

    const patch = req.body as {
      name?: string;
      parentId?: number | null;
      visibleToPlayers?: boolean;
      cascadeToChildren?: boolean;
      textContent?: string;
      externalUrl?: string | null;
      sortOrder?: number;
      tags?: string;
      fileKind?: HandoutFileKind;
    };

    const nextName =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim()
        : existing.name;

    let nextParentId = existing.parent_id;
    if ('parentId' in patch) {
      if (patch.parentId === null) {
        nextParentId = null;
      } else if (
        typeof patch.parentId === 'number' &&
        Number.isFinite(patch.parentId)
      ) {
        if (patch.parentId === id) {
          res.status(400).json({ error: 'Cannot move a folder into itself' });
          return;
        }
        const allRows = db
          .prepare('SELECT id, parent_id, node_type FROM handouts WHERE campaign_id = ?')
          .all(campaignId) as Array<{
          id: number;
          parent_id: number | null;
          node_type: string;
        }>;
        const byId = new Map(allRows.map((r) => [r.id, r]));
        const targetFolder = byId.get(patch.parentId);
        if (!targetFolder || targetFolder.node_type !== 'folder') {
          res.status(400).json({ error: 'Target folder not found' });
          return;
        }
        // Check cycle
        let cur: typeof targetFolder | undefined = targetFolder;
        while (cur) {
          if (cur.id === id) {
            res
              .status(400)
              .json({ error: 'Cannot move a folder into one of its subfolders' });
            return;
          }
          cur = cur.parent_id !== null ? byId.get(cur.parent_id) : undefined;
        }
        nextParentId = targetFolder.id;
      }
    }

    const nextVis =
      typeof patch.visibleToPlayers === 'boolean'
        ? patch.visibleToPlayers
          ? 1
          : 0
        : existing.visible_to_players;
    const nextText =
      typeof patch.textContent === 'string'
        ? patch.textContent
        : existing.text_content;
    const nextSize =
      typeof patch.textContent === 'string'
        ? Buffer.byteLength(patch.textContent, 'utf8')
        : existing.size_bytes;
    const rawNextExternalUrl =
      'externalUrl' in patch
        ? typeof patch.externalUrl === 'string'
          ? patch.externalUrl.trim() || null
          : null
        : existing.external_url;
    if (rawNextExternalUrl && !/^https?:\/\//i.test(rawNextExternalUrl)) {
      res.status(400).json({ error: 'externalUrl must start with http:// or https://' });
      return;
    }
    const nextExternalUrl = rawNextExternalUrl;
    const nextSortOrder =
      typeof patch.sortOrder === 'number' && Number.isFinite(patch.sortOrder)
        ? patch.sortOrder
        : existing.sort_order;
    const nextTags =
      typeof patch.tags === 'string'
        ? patch.tags.trim()
        : existing.tags || '';
    const nextFileKind: HandoutFileKind =
      existing.node_type === 'folder'
        ? 'folder'
        : patch.fileKind &&
          patch.fileKind !== 'folder' &&
          VALID_HANDOUT_FILE_KINDS.has(patch.fileKind)
        ? patch.fileKind
        : existing.file_kind;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE handouts
       SET name = ?, parent_id = ?, visible_to_players = ?, text_content = ?,
           size_bytes = ?, external_url = ?, sort_order = ?, tags = ?,
           file_kind = ?, updated_at = ?
       WHERE id = ? AND campaign_id = ?`
    ).run(
      nextName,
      nextParentId,
      nextVis,
      nextText,
      nextSize,
      nextExternalUrl,
      nextSortOrder,
      nextTags,
      nextFileKind,
      now,
      id,
      campaignId
    );

    // Sync rename / edits to linked maps or automation_assets
    if (existing.linked_map_id && nextName !== existing.name) {
      db.prepare(
        'UPDATE maps SET name = ? WHERE id = ? AND campaign_id = ?'
      ).run(nextName, existing.linked_map_id, campaignId);
      db.prepare(
        'UPDATE scenes SET name = ?, updated_at = ? WHERE map_id = ? AND campaign_id = ?'
      ).run(nextName, now, existing.linked_map_id, campaignId);
      const active = getAuthoritativeScene(campaignId);
      if (active) {
        const row = db
          .prepare('SELECT name FROM scenes WHERE id = ?')
          .get(active.id) as { name: string } | undefined;
        if (row) {
          active.name = row.name;
          active.updatedAt = now;
        }
      }
      broadcastSnapshotToAll(campaignId);
    }

    if (existing.linked_automation_asset_id) {
      const autoKind = nextFileKind === 'audio' ? 'sfx' : 'vfx';
      db.prepare(
        `UPDATE automation_assets
         SET name = ?, kind = ?, external_url = ?
         WHERE id = ? AND campaign_id = ?`
      ).run(
        nextName,
        autoKind,
        nextExternalUrl,
        existing.linked_automation_asset_id,
        campaignId
      );
      broadcastDelta(
        campaignId,
        { type: 'automation-assets:updated' },
        req.user!.id
      );
    }

    // If making a node visible, also ensure its ancestor folders are visible so players can access it;
    // if toggling a folder with cascadeToChildren, cascade visibility to all descendants.
    if (typeof patch.visibleToPlayers === 'boolean') {
      const allRows = db
        .prepare('SELECT id, parent_id FROM handouts WHERE campaign_id = ?')
        .all(campaignId) as Array<{ id: number; parent_id: number | null }>;

      if (patch.visibleToPlayers && nextParentId !== null) {
        const byId = new Map(allRows.map((r) => [r.id, r]));
        let anc = byId.get(nextParentId);
        const updAnc = db.prepare(
          'UPDATE handouts SET visible_to_players = 1, updated_at = ? WHERE id = ?'
        );
        while (anc) {
          updAnc.run(now, anc.id);
          anc = anc.parent_id !== null ? byId.get(anc.parent_id) : undefined;
        }
      }

      if (existing.node_type === 'folder' && patch.cascadeToChildren !== false) {
        const childrenByParent = new Map<number, number[]>();
        for (const r of allRows) {
          if (r.parent_id !== null) {
            const list = childrenByParent.get(r.parent_id) ?? [];
            list.push(r.id);
            childrenByParent.set(r.parent_id, list);
          }
        }
        const queue = [...(childrenByParent.get(id) ?? [])];
        const updChild = db.prepare(
          'UPDATE handouts SET visible_to_players = ?, updated_at = ? WHERE id = ?'
        );
        while (queue.length > 0) {
          const cid = queue.shift()!;
          updChild.run(nextVis, now, cid);
          const grand = childrenByParent.get(cid);
          if (grand) queue.push(...grand);
        }
      }
    }

    const updated = db
      .prepare('SELECT * FROM handouts WHERE id = ?')
      .get(id) as unknown as HandoutRow;

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ handout: serializeHandoutRow(updated) });
  }
);

app.put(
  '/api/handouts/:id/file',
  requireGm,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '250mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: 'Empty file upload' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM handouts WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as unknown as HandoutRow | undefined;

    if (!existing || existing.node_type === 'folder') {
      res.status(404).json({ error: 'Journal file entry not found' });
      return;
    }

    const rawName =
      String(req.query.name ?? existing.name).trim() || existing.name;
    const contentType = String(req.headers['content-type'] ?? '');
    const meta = classifyHandoutFile(rawName, contentType);
    const safeExt = meta.ext.replace(/[^a-z0-9]/gi, '') || 'bin';
    const now = new Date().toISOString();

    let nextStoragePath = existing.storage_path;
    let nextTextContent = existing.text_content;

    if (existing.linked_map_id) {
      const check = validateMapMediaMagicBytes(body);
      if (!check.valid || !check.mime) {
        res
          .status(400)
          .json({ error: 'Replacement map must be a valid image or video' });
        return;
      }
      const newMapStorage = writeBlobFile(
        `map-${existing.linked_map_id}`,
        check.mime,
        body
      );
      db.prepare(
        'UPDATE maps SET storage_path = ?, size_bytes = ?, blob = zeroblob(0), mime = ? WHERE id = ? AND campaign_id = ?'
      ).run(newMapStorage, body.length, check.mime, existing.linked_map_id, campaignId);
      db.prepare(
        'UPDATE scenes SET map_storage_path = ?, map_blob = NULL, map_mime = ?, updated_at = ? WHERE map_id = ? AND campaign_id = ?'
      ).run(newMapStorage, check.mime, now, existing.linked_map_id, campaignId);
      markBlobUpdated(campaignId, 'map', req.user!.id);
    } else if (existing.linked_automation_asset_id) {
      const autoRow = db
        .prepare(
          'SELECT storage_path FROM automation_assets WHERE id = ? AND campaign_id = ?'
        )
        .get(existing.linked_automation_asset_id, campaignId) as
        | { storage_path: string | null }
        | undefined;
      if (autoRow?.storage_path) {
        const oldFp = path.join(
          AUTOMATION_ASSETS_DIR,
          path.basename(autoRow.storage_path)
        );
        try {
          if (fs.existsSync(oldFp)) fs.unlinkSync(oldFp);
        } catch {
          // ignore
        }
      }
      const diskName = `auto-asset-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${safeExt}`;
      fs.writeFileSync(path.join(AUTOMATION_ASSETS_DIR, diskName), body);
      const autoKind = meta.fileKind === 'audio' ? 'sfx' : 'vfx';
      db.prepare(
        `UPDATE automation_assets
         SET storage_path = ?, mime = ?, kind = ?, size_bytes = ?
         WHERE id = ? AND campaign_id = ?`
      ).run(
        diskName,
        meta.mime,
        autoKind,
        body.length,
        existing.linked_automation_asset_id,
        campaignId
      );
      broadcastDelta(
        campaignId,
        { type: 'automation-assets:updated' },
        req.user!.id
      );
    } else if (existing.linked_avatar_file) {
      const check = validateImageMagicBytes(body);
      if (!check.valid || !check.mime) {
        res
          .status(400)
          .json({ error: 'Replacement avatar must be a valid image' });
        return;
      }
      const fp = path.join(
        AVATARS_DIR,
        path.basename(existing.linked_avatar_file)
      );
      fs.writeFileSync(fp, body);
    } else if (
      (meta.fileKind === 'text' || meta.fileKind === 'log') &&
      body.length <= 5 * 1024 * 1024
    ) {
      if (existing.storage_path) {
        const oldFp = path.join(
          HANDOUTS_DIR,
          path.basename(existing.storage_path)
        );
        try {
          if (fs.existsSync(oldFp)) fs.unlinkSync(oldFp);
        } catch {
          // ignore
        }
      }
      nextStoragePath = null;
      nextTextContent = body.toString('utf8');
    } else {
      if (existing.storage_path) {
        const oldFp = path.join(
          HANDOUTS_DIR,
          path.basename(existing.storage_path)
        );
        try {
          if (fs.existsSync(oldFp)) fs.unlinkSync(oldFp);
        } catch {
          // ignore
        }
      }
      const diskName = `handout-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${safeExt}`;
      fs.writeFileSync(path.join(HANDOUTS_DIR, diskName), body);
      nextStoragePath = diskName;
    }

    db.prepare(
      `UPDATE handouts
       SET file_kind = ?, mime = ?, storage_path = ?, text_content = ?,
           size_bytes = ?, updated_at = ?
       WHERE id = ? AND campaign_id = ?`
    ).run(
      meta.fileKind,
      meta.mime,
      nextStoragePath,
      nextTextContent,
      body.length,
      now,
      id,
      campaignId
    );

    const updated = db
      .prepare('SELECT * FROM handouts WHERE id = ?')
      .get(id) as unknown as HandoutRow;

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ handout: serializeHandoutRow(updated) });
  }
);

app.post(
  '/api/handouts/:id/use-as-map',
  requireGm,
  uploadLimiter,
  async (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const target = db
      .prepare('SELECT * FROM handouts WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as unknown as HandoutRow | undefined;

    if (!target || target.node_type === 'folder') {
      res.status(404).json({ error: 'Journal entry not found' });
      return;
    }

    if (target.linked_map_id) {
      const existingMap = db
        .prepare('SELECT id, name, mime FROM maps WHERE id = ? AND campaign_id = ?')
        .get(target.linked_map_id, campaignId) as
        | { id: number; name: string; mime: string }
        | undefined;
      if (existingMap) {
        res.json({ mapId: existingMap.id, name: existingMap.name, mime: existingMap.mime });
        return;
      }
    }

    let buf: Buffer | null = null;
    if (target.storage_path) {
      const fp = path.join(HANDOUTS_DIR, path.basename(target.storage_path));
      if (fs.existsSync(fp)) buf = fs.readFileSync(fp);
    } else if (target.linked_automation_asset_id) {
      const autoRow = db
        .prepare(
          'SELECT storage_path, external_url FROM automation_assets WHERE id = ? AND campaign_id = ?'
        )
        .get(target.linked_automation_asset_id, campaignId) as
        | { storage_path: string | null; external_url: string | null }
        | undefined;
      if (autoRow?.storage_path) {
        const fp = path.join(
          AUTOMATION_ASSETS_DIR,
          path.basename(autoRow.storage_path)
        );
        if (fs.existsSync(fp)) buf = fs.readFileSync(fp);
      } else if (autoRow?.external_url) {
        try {
          const fetched = await safeFetchExternal(autoRow.external_url, {
            maxBytes: 250 * 1024 * 1024,
            timeoutMs: 30_000,
          });
          buf = fetched.buffer;
        } catch {
          buf = null;
        }
      }
    } else if (target.linked_avatar_file) {
      const fp = path.join(
        AVATARS_DIR,
        path.basename(target.linked_avatar_file)
      );
      if (fs.existsSync(fp)) buf = fs.readFileSync(fp);
    } else if (target.external_url) {
      try {
        const fetched = await safeFetchExternal(target.external_url, {
          maxBytes: 250 * 1024 * 1024,
          timeoutMs: 30_000,
        });
        buf = fetched.buffer;
      } catch {
        buf = null;
      }
    }

    if (!buf) {
      res
        .status(400)
        .json({ error: 'Could not read media bytes for this Journal entry' });
      return;
    }

    const check = validateMapMediaMagicBytes(buf);
    if (!check.valid || !check.mime) {
      res
        .status(400)
        .json({ error: 'Entry is not a valid map image or video file' });
      return;
    }

    const cleanName = target.name.replace(/\.[^.]+$/, '') || target.name;
    const now = new Date().toISOString();
    const mapStorage = writeBlobFile('map', check.mime, buf);
    const result = db
      .prepare(
        `INSERT INTO maps (campaign_id, name, mime, blob, storage_path, size_bytes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        campaignId,
        cleanName,
        check.mime,
        Buffer.alloc(0),
        mapStorage,
        buf.length,
        req.user!.id,
        now
      );
    const mapId = Number(result.lastInsertRowid);

    // Tag this entry as map-ready without removing its existing storage
    const existingTags = (target.tags || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (!existingTags.some((t) => t.toLowerCase() === 'map')) {
      existingTags.push('map');
    }
    db.prepare(
      'UPDATE handouts SET tags = ?, updated_at = ? WHERE id = ? AND campaign_id = ?'
    ).run(existingTags.join(', '), now, id, campaignId);

    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ mapId, name: cleanName, mime: check.mime });
  }
);

function deleteHandoutNodesWithLinkedCleanup(
  campaignId: number,
  rootIds: number[],
  actorUserId: number
): number[] {
  const allRows = db
    .prepare(
      `SELECT id, parent_id, storage_path, linked_map_id,
              linked_automation_asset_id, linked_avatar_file
       FROM handouts WHERE campaign_id = ?`
    )
    .all(campaignId) as Array<{
    id: number;
    parent_id: number | null;
    storage_path: string | null;
    linked_map_id: number | null;
    linked_automation_asset_id: number | null;
    linked_avatar_file: string | null;
  }>;

  const byId = new Map(allRows.map((r) => [r.id, r]));
  const childrenByParent = new Map<number, typeof allRows>();
  for (const r of allRows) {
    if (r.parent_id !== null) {
      const list = childrenByParent.get(r.parent_id) ?? [];
      list.push(r);
      childrenByParent.set(r.parent_id, list);
    }
  }

  const toDeleteMap = new Map<number, (typeof allRows)[number]>();
  const queue: number[] = [];
  for (const rid of rootIds) {
    const t = byId.get(rid);
    if (t && !toDeleteMap.has(t.id)) {
      toDeleteMap.set(t.id, t);
      queue.push(t.id);
    }
  }

  while (queue.length > 0) {
    const pid = queue.shift()!;
    const kids = childrenByParent.get(pid) ?? [];
    for (const k of kids) {
      if (!toDeleteMap.has(k.id)) {
        toDeleteMap.set(k.id, k);
        queue.push(k.id);
      }
    }
  }

  const toDelete = Array.from(toDeleteMap.values());
  let touchedAutomationAssets = false;

  for (const item of toDelete) {
    if (item.storage_path) {
      const fp = path.join(HANDOUTS_DIR, path.basename(item.storage_path));
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
        // ignore disk unlink errors
      }
    }
    if (item.linked_map_id) {
      db.prepare('DELETE FROM maps WHERE id = ? AND campaign_id = ?').run(
        item.linked_map_id,
        campaignId
      );
    }
    if (item.linked_automation_asset_id) {
      const autoRow = db
        .prepare(
          'SELECT storage_path FROM automation_assets WHERE id = ? AND campaign_id = ?'
        )
        .get(item.linked_automation_asset_id, campaignId) as
        | { storage_path: string | null }
        | undefined;
      if (autoRow?.storage_path) {
        const fp = path.join(
          AUTOMATION_ASSETS_DIR,
          path.basename(autoRow.storage_path)
        );
        try {
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        } catch {
          // ignore
        }
      }
      db.prepare(
        'DELETE FROM automation_assets WHERE id = ? AND campaign_id = ?'
      ).run(item.linked_automation_asset_id, campaignId);
      touchedAutomationAssets = true;
    }
    if (item.linked_avatar_file) {
      const otherRefs = db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM handouts WHERE linked_avatar_file = ? AND id != ?'
        )
        .get(item.linked_avatar_file, item.id) as { cnt: number };
      if (otherRefs.cnt === 0) {
        const fp = path.join(
          AVATARS_DIR,
          path.basename(item.linked_avatar_file)
        );
        try {
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        } catch {
          // ignore
        }
      }
    }
  }

  const delStmt = db.prepare(
    'DELETE FROM handouts WHERE id = ? AND campaign_id = ?'
  );
  for (const item of toDelete) {
    delStmt.run(item.id, campaignId);
  }

  if (touchedAutomationAssets) {
    broadcastDelta(
      campaignId,
      { type: 'automation-assets:updated' },
      actorUserId
    );
  }
  broadcastDelta(campaignId, { type: 'handout:updated' }, actorUserId);

  return toDelete.map((d) => d.id);
}

app.post(
  '/api/handouts/bulk',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const {
      ids,
      action,
      parentId,
      visibleToPlayers,
    } = req.body as {
      ids?: number[];
      action?: 'move' | 'visibility' | 'delete';
      parentId?: number | null;
      visibleToPlayers?: boolean;
    };

    const validIds = Array.isArray(ids)
      ? ids.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    if (validIds.length === 0) {
      res.status(400).json({ error: 'No items selected' });
      return;
    }

    const now = new Date().toISOString();

    if (action === 'delete') {
      const deletedIds = deleteHandoutNodesWithLinkedCleanup(
        campaignId,
        validIds,
        req.user!.id
      );
      res.json({ ok: true, deletedIds });
      return;
    }

    if (action === 'move') {
      let targetParentId: number | null = null;
      if (typeof parentId === 'number' && Number.isFinite(parentId)) {
        const folderRow = db
          .prepare(
            `SELECT id FROM handouts
             WHERE id = ? AND campaign_id = ? AND node_type = 'folder'`
          )
          .get(parentId, campaignId) as { id: number } | undefined;
        if (!folderRow) {
          res.status(400).json({ error: 'Target folder not found' });
          return;
        }
        targetParentId = folderRow.id;
      }

      // Build ancestor set of targetParentId to prevent folder cycles
      const ancestorIds = new Set<number>();
      if (targetParentId !== null) {
        const parentLookup = new Map<number, number | null>();
        const folderRows = db
          .prepare(
            `SELECT id, parent_id FROM handouts
             WHERE campaign_id = ? AND node_type = 'folder'`
          )
          .all(campaignId) as Array<{ id: number; parent_id: number | null }>;
        for (const f of folderRows) parentLookup.set(f.id, f.parent_id);
        let cur: number | null = targetParentId;
        let guard = 0;
        while (cur !== null && guard < 100) {
          ancestorIds.add(cur);
          cur = parentLookup.get(cur) ?? null;
          guard++;
        }
      }

      const updMove = db.prepare(
        `UPDATE handouts SET parent_id = ?, updated_at = ?
         WHERE id = ? AND campaign_id = ? AND (? IS NULL OR id != ?)`
      );
      for (const itemId of validIds) {
        if (ancestorIds.has(itemId)) continue;
        updMove.run(
          targetParentId,
          now,
          itemId,
          campaignId,
          targetParentId,
          targetParentId
        );
      }
      broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
      res.json({ ok: true });
      return;
    }

    if (action === 'visibility' && typeof visibleToPlayers === 'boolean') {
      const vis = visibleToPlayers ? 1 : 0;
      const updVis = db.prepare(
        'UPDATE handouts SET visible_to_players = ?, updated_at = ? WHERE id = ? AND campaign_id = ?'
      );
      for (const itemId of validIds) {
        updVis.run(vis, now, itemId, campaignId);
      }
      broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
      res.json({ ok: true });
      return;
    }

    res.status(400).json({ error: 'Invalid bulk action' });
  }
);

app.delete(
  '/api/handouts/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const exists = db
      .prepare('SELECT id FROM handouts WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId);
    if (!exists) {
      res.status(404).json({ error: 'Journal entry not found' });
      return;
    }
    const deletedIds = deleteHandoutNodesWithLinkedCleanup(
      campaignId,
      [id],
      req.user!.id
    );
    res.json({ ok: true, deletedIds });
  }
);

// --- Automation Media Assets (VFX / SFX / Handout Media) ---
const AUTOMATION_ASSETS_DIR = path.resolve(
  process.cwd(),
  'data',
  'automation-assets'
);
fs.mkdirSync(AUTOMATION_ASSETS_DIR, { recursive: true });

type AutomationAssetKind = 'vfx' | 'sfx';

interface AutomationAssetRow {
  id: number;
  campaign_id: number;
  name: string;
  kind: AutomationAssetKind;
  mime: string;
  storage_path: string | null;
  external_url: string | null;
  size_bytes: number;
  created_by: number | null;
  created_at: string;
}

function serializeAutomationAssetRow(row: AutomationAssetRow) {
  const extMatch = (row.storage_path || row.name || '')
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/);
  const extSuffix = extMatch ? `.${extMatch[1]}` : '';
  return {
    id: row.id,
    campaignId: row.campaign_id,
    name: row.name,
    kind: row.kind,
    mime: row.mime,
    url: row.storage_path
      ? `/api/automation-assets/${row.id}/file${extSuffix}`
      : row.external_url ?? '',
    externalUrl: row.external_url,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}

function classifyAutomationAsset(
  fileName: string,
  mimeHeader = ''
): { kind: AutomationAssetKind; mime: string; ext: string } {
  const meta = classifyHandoutFile(fileName, mimeHeader);
  if (meta.fileKind === 'audio') {
    return { kind: 'sfx', mime: meta.mime, ext: meta.ext };
  }
  return { kind: 'vfx', mime: meta.mime, ext: meta.ext };
}

function prettyAssetName(rawName: string): string {
  const base = rawName.trim().replace(/\.[^/.]+$/, '');
  return base || rawName.trim() || 'Uploaded Asset';
}

app.get(
  '/api/automation-assets',
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const rows = db
      .prepare(
        `SELECT * FROM automation_assets
         WHERE campaign_id = ?
         ORDER BY name COLLATE NOCASE ASC, id ASC`
      )
      .all(campaignId) as unknown as AutomationAssetRow[];
    res.json({ assets: rows.map(serializeAutomationAssetRow) });
  }
);

app.post(
  '/api/automation-assets/upload',
  requireGm,
  uploadLimiter,
  express.raw({ type: '*/*', limit: '250mb' }),
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: 'Empty file upload' });
      return;
    }

    const rawName =
      String(req.query.name ?? 'Uploaded Asset').trim() || 'Uploaded Asset';
    const explicitKind = String(req.query.kind ?? '').toLowerCase();
    const contentType = String(req.headers['content-type'] ?? '');

    const meta = classifyAutomationAsset(rawName, contentType);
    const finalKind: AutomationAssetKind =
      explicitKind === 'sfx' || explicitKind === 'vfx'
        ? (explicitKind as AutomationAssetKind)
        : meta.kind;

    const safeExt = meta.ext.replace(/[^a-z0-9]/gi, '') || 'bin';
    const diskName = `auto-asset-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}.${safeExt}`;
    fs.writeFileSync(path.join(AUTOMATION_ASSETS_DIR, diskName), body);

    const displayName = prettyAssetName(rawName);
    const now = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO automation_assets (
          campaign_id, name, kind, mime, storage_path, external_url,
          size_bytes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        campaignId,
        displayName,
        finalKind,
        meta.mime,
        diskName,
        body.length,
        req.user!.id,
        now
      );

    const created = db
      .prepare('SELECT * FROM automation_assets WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as AutomationAssetRow;

    broadcastDelta(
      campaignId,
      { type: 'automation-assets:updated' },
      req.user!.id
    );
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({ asset: serializeAutomationAssetRow(created) });
  }
);

app.post(
  '/api/automation-assets/url',
  requireGm,
  uploadLimiter,
  async (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const {
      url: rawUrl,
      name,
      kind: explicitKind,
      downloadToServer,
    } = req.body as {
      url?: string;
      name?: string;
      kind?: AutomationAssetKind;
      downloadToServer?: boolean;
    };

    const cleanUrl = (rawUrl ?? '').trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      res
        .status(400)
        .json({ error: 'A valid http:// or https:// URL is required' });
      return;
    }

    const classified = classifyExternalUrl(cleanUrl);
    let finalKind: AutomationAssetKind =
      explicitKind === 'sfx' || explicitKind === 'vfx'
        ? explicitKind
        : classified.fileKind === 'audio'
        ? 'sfx'
        : 'vfx';
    let finalName =
      (name ?? '').trim() || prettyAssetName(classified.inferredName);
    let finalMime = '';
    let storagePath: string | null = null;
    let sizeBytes = 0;

    const shouldTryDownload =
      downloadToServer !== false && !classified.isGoogleWorkspace;

    if (shouldTryDownload) {
      try {
        const { buffer: buf, contentType } = await safeFetchExternal(cleanUrl, {
          maxBytes: 50 * 1024 * 1024,
          timeoutMs: 15_000,
        });
        sizeBytes = buf.length;
        const fileMeta = classifyAutomationAsset(
          classified.inferredName,
          contentType
        );
        if (explicitKind !== 'sfx' && explicitKind !== 'vfx') {
          finalKind = fileMeta.kind;
        }
        finalMime = fileMeta.mime;
        const safeExt = fileMeta.ext.replace(/[^a-z0-9]/gi, '') || 'bin';
        const diskName = `auto-asset-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 8)}.${safeExt}`;
        fs.writeFileSync(path.join(AUTOMATION_ASSETS_DIR, diskName), buf);
        storagePath = diskName;
      } catch {
        // Fall back to external_url reference if download fails
      }
    }

    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO automation_assets (
          campaign_id, name, kind, mime, storage_path, external_url,
          size_bytes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        campaignId,
        finalName,
        finalKind,
        finalMime,
        storagePath,
        cleanUrl,
        sizeBytes,
        req.user!.id,
        now
      );

    const created = db
      .prepare('SELECT * FROM automation_assets WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as AutomationAssetRow;

    broadcastDelta(
      campaignId,
      { type: 'automation-assets:updated' },
      req.user!.id
    );
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.status(201).json({ asset: serializeAutomationAssetRow(created) });
  }
);

app.get(
  ['/api/automation-assets/:id/file', '/api/automation-assets/:id/file.:ext'],
  requireCampaignMember,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);

    const target = db
      .prepare(
        'SELECT * FROM automation_assets WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as unknown as AutomationAssetRow | undefined;

    if (!target || !target.storage_path) {
      res.status(404).end();
      return;
    }

    const fullPath = path.join(
      AUTOMATION_ASSETS_DIR,
      path.basename(target.storage_path)
    );
    if (!fs.existsSync(fullPath)) {
      res.status(404).end();
      return;
    }

    const stat = fs.statSync(fullPath);
    const total = stat.size;
    const mime = target.mime || 'application/octet-stream';
    const isAssetSvg = /^image\/svg\+xml/i.test(mime);
    const safeAssetMime = /^(?:text\/html|application\/xhtml\+xml)/i.test(mime)
      ? 'application/octet-stream'
      : mime;
    const range = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', safeAssetMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      isAssetSvg
        ? "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        : "default-src 'none'; sandbox"
    );
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        start >= total ||
        end >= total ||
        start > end
      ) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(fullPath).pipe(res);
  }
);

app.patch(
  '/api/automation-assets/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const existing = db
      .prepare(
        'SELECT * FROM automation_assets WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as unknown as AutomationAssetRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Automation asset not found' });
      return;
    }

    const patch = req.body as {
      name?: string;
      kind?: AutomationAssetKind;
    };

    const nextName =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim()
        : existing.name;
    const nextKind: AutomationAssetKind =
      patch.kind === 'sfx' || patch.kind === 'vfx' ? patch.kind : existing.kind;

    db.prepare(
      `UPDATE automation_assets
       SET name = ?, kind = ?
       WHERE id = ? AND campaign_id = ?`
    ).run(nextName, nextKind, id, campaignId);

    db.prepare(
      `UPDATE handouts
       SET name = ?, tags = ?, updated_at = ?
       WHERE linked_automation_asset_id = ? AND campaign_id = ?`
    ).run(nextName, nextKind, new Date().toISOString(), id, campaignId);

    const updated = db
      .prepare('SELECT * FROM automation_assets WHERE id = ?')
      .get(id) as unknown as AutomationAssetRow;

    broadcastDelta(
      campaignId,
      { type: 'automation-assets:updated' },
      req.user!.id
    );
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ asset: serializeAutomationAssetRow(updated) });
  }
);

app.delete(
  '/api/automation-assets/:id',
  requireGm,
  sensitiveLimiter,
  (req: AuthedRequest, res) => {
    const campaignId = req.user!.campaignId!;
    const id = Number(req.params.id);
    const existing = db
      .prepare(
        'SELECT * FROM automation_assets WHERE id = ? AND campaign_id = ?'
      )
      .get(id, campaignId) as unknown as AutomationAssetRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Automation asset not found' });
      return;
    }

    if (existing.storage_path) {
      const fp = path.join(
        AUTOMATION_ASSETS_DIR,
        path.basename(existing.storage_path)
      );
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
        // ignore disk unlink errors
      }
    }

    db.prepare(
      'DELETE FROM automation_assets WHERE id = ? AND campaign_id = ?'
    ).run(id, campaignId);
    db.prepare(
      'DELETE FROM handouts WHERE linked_automation_asset_id = ? AND campaign_id = ?'
    ).run(id, campaignId);

    broadcastDelta(
      campaignId,
      { type: 'automation-assets:updated' },
      req.user!.id
    );
    broadcastDelta(campaignId, { type: 'handout:updated' }, req.user!.id);
    res.json({ ok: true });
  }
);

// Localhost-only GM automation API (token-authenticated)
registerGmApi(app);

// Serve built frontend if available
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Terminal JSON error middleware so uncaught errors never leak HTML stack traces
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (status >= 500) {
      console.error('[Arena VTT] Unhandled route error:', err);
    }
    if (res.headersSent) return;
    res.status(status).json({
      error:
        status === 400
          ? 'Invalid request payload'
          : status === 413
          ? 'Payload too large'
          : 'Internal server error',
    });
  }
);

attachRealtimeServer(server);

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Arena VTT] Received ${signal}, flushing state and checkpointing SQLite...`);
  try {
    flushAuthoritativeStateNow();
  } catch (err) {
    console.warn('[Arena VTT] Error flushing authoritative state:', err);
  }
  closeMainDb();
  closePf1eDb();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

const HOST = process.env.HOST?.trim() || '0.0.0.0';
server.listen(PORT, HOST, () => {
  console.log(
    `Arena VTT Authoritative SQLite + WebSocket server listening on http://${HOST}:${PORT}`
  );
});
