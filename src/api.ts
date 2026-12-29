import type {
  AuditLogEntry,
  AutomationAsset,
  AutomationAssetKind,
  CampaignSummary,
  CharacterCategory,
  ChatMessage,
  HandoutFileKind,
  HandoutItem,
  Pf1eCatalogItem,
  Pf1eCatalogSources,
  Pf1eCharacter,
  Pf1eCodexNode,
  Pf1eRuleDetail,
  Pf1eRuleSummary,
  RuleRecord,
  SavedMapSummary,
  SceneData,
  SceneSummary,
  User,
  UserRole,
} from './types';

async function jsonRequest<T>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getMe: () => jsonRequest<{ user: User | null }>('/api/auth/me'),

  login: (username: string, password: string) =>
    jsonRequest<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () =>
    jsonRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  // Admin: User Management
  listAdminUsers: () => jsonRequest<{ users: User[] }>('/api/admin/users'),

  createAdminUser: (payload: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
    isAdmin: boolean;
  }) =>
    jsonRequest<{ user: User }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAdminUser: (
    id: number,
    payload: {
      displayName?: string;
      role?: UserRole;
      isAdmin?: boolean;
      isActive?: boolean;
      password?: string;
    }
  ) =>
    jsonRequest<{ ok: boolean }>(`/api/admin/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteAdminUser: (id: number) =>
    jsonRequest<{ ok: boolean }>(`/api/admin/users/${id}`, {
      method: 'DELETE',
    }),

  // Lobby & Campaign Management
  listUserDirectory: () =>
    jsonRequest<{
      users: Array<{ id: number; username: string; displayName: string; role: UserRole }>;
    }>('/api/users/directory'),

  listCampaigns: () =>
    jsonRequest<{ campaigns: CampaignSummary[]; canCreateCampaign: boolean }>(
      '/api/campaigns'
    ),

  createCampaign: (name: string) =>
    jsonRequest<{ campaign: CampaignSummary }>('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  renameCampaign: (id: number, name: string) =>
    jsonRequest<{ ok: boolean }>(`/api/campaigns/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),

  deleteCampaign: (id: number) =>
    jsonRequest<{ ok: boolean }>(`/api/campaigns/${id}`, {
      method: 'DELETE',
    }),

  assignCampaignMember: (id: number, userId: number, role: UserRole) =>
    jsonRequest<{ ok: boolean }>(`/api/campaigns/${id}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId, role }),
    }),

  removeCampaignMember: (id: number, userId: number) =>
    jsonRequest<{ ok: boolean }>(`/api/campaigns/${id}/members/${userId}`, {
      method: 'DELETE',
    }),

  enterCampaign: (id: number) =>
    jsonRequest<{ ok: boolean; campaignId: number; role: UserRole }>(
      `/api/campaigns/${id}/enter`,
      { method: 'POST' }
    ),

  leaveCampaign: () =>
    jsonRequest<{ ok: boolean }>('/api/campaigns/leave', { method: 'POST' }),

  listUsers: () => jsonRequest<{ users: User[] }>('/api/users'),

  listAuditLogs: () => jsonRequest<{ logs: AuditLogEntry[] }>('/api/audit'),

  listScenes: () => jsonRequest<{ scenes: SceneSummary[] }>('/api/scenes'),

  getActiveScene: () => jsonRequest<{ scene: SceneData }>('/api/scenes/active'),

  createScene: (name: string) =>
    jsonRequest<{ scene: SceneData }>('/api/scenes', {
      method: 'POST',
      body: JSON.stringify({ name, activate: true }),
    }),

  activateScene: (id: number) =>
    jsonRequest<{ scene: SceneData }>(`/api/scenes/${id}/activate`, {
      method: 'POST',
    }),

  deleteScene: (id: number) =>
    jsonRequest<{ ok: boolean }>(`/api/scenes/${id}`, {
      method: 'DELETE',
    }),

  renameScene: (id: number, name: string) =>
    jsonRequest<{ ok: boolean; id: number; name: string }>(
      `/api/scenes/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }
    ),

  listMaps: () => jsonRequest<{ maps: SavedMapSummary[] }>('/api/maps'),

  uploadSavedMap: async (
    name: string,
    blob: Blob,
    sceneId?: number
  ): Promise<{ map: SavedMapSummary }> => {
    const qs = new URLSearchParams({ name });
    if (sceneId !== undefined) qs.set('sceneId', String(sceneId));
    const res = await fetch(`/api/maps?${qs.toString()}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    });
    const data = (await res.json().catch(() => ({}))) as {
      map?: SavedMapSummary;
      error?: string;
    };
    if (!res.ok || !data.map) {
      throw new Error(data.error || `Map save failed (${res.status})`);
    }
    return { map: data.map };
  },

  renameSavedMap: (id: number, name: string) =>
    jsonRequest<{ ok: boolean; id: number; name: string }>(`/api/maps/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  importMapFromUrl: (url: string, name?: string) =>
    jsonRequest<{ map: SavedMapSummary }>('/api/maps/from-url', {
      method: 'POST',
      body: JSON.stringify({ url, name }),
    }),

  fetchSavedMapBlob: async (mapId: number): Promise<Blob> => {
    const res = await fetch(`/api/maps/${mapId}`, {
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error(`Map fetch failed (${res.status})`);
    return res.blob();
  },

  applySavedMapToScene: (sceneId: number, mapId: number) =>
    jsonRequest<{ ok: boolean }>(`/api/scenes/${sceneId}/apply-map`, {
      method: 'POST',
      body: JSON.stringify({ mapId }),
    }),

  deleteSavedMap: (mapId: number) =>
    jsonRequest<{ ok: boolean }>(`/api/maps/${mapId}`, {
      method: 'DELETE',
    }),

  uploadSceneMap: async (id: number, blob: Blob): Promise<void> => {
    const res = await fetch(`/api/scenes/${id}/map`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'image/png' },
      body: blob,
    });
    if (!res.ok) throw new Error(`Map upload failed (${res.status})`);
  },

  fetchSceneMapBlob: async (id: number): Promise<Blob | null> => {
    const res = await fetch(`/api/scenes/${id}/map`, {
      credentials: 'same-origin',
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Map fetch failed (${res.status})`);
    return res.blob();
  },

  uploadSceneFog: async (id: number, blob: Blob): Promise<void> => {
    const res = await fetch(`/api/scenes/${id}/fog`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
    });
    if (!res.ok) throw new Error(`Fog upload failed (${res.status})`);
  },

  fetchSceneFogBlob: async (id: number): Promise<Blob | null> => {
    const res = await fetch(`/api/scenes/${id}/fog`, {
      credentials: 'same-origin',
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Fog fetch failed (${res.status})`);
    return res.blob();
  },

  uploadScenePaint: async (id: number, blob: Blob): Promise<void> => {
    const res = await fetch(`/api/scenes/${id}/paint`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
    });
    if (!res.ok) throw new Error(`Paint upload failed (${res.status})`);
  },

  fetchScenePaintBlob: async (id: number): Promise<Blob | null> => {
    const res = await fetch(`/api/scenes/${id}/paint`, {
      credentials: 'same-origin',
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Paint fetch failed (${res.status})`);
    return res.blob();
  },

  listRules: () => jsonRequest<{ rules: RuleRecord[] }>('/api/rules'),

  saveRule: (
    key: string,
    title: string,
    category: string,
    value: Record<string, unknown>
  ) =>
    jsonRequest<{ ok: boolean }>(`/api/rules/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify({ title, category, value }),
    }),

  listPf1eCategories: () =>
    jsonRequest<{ categories: Array<{ category: string; count: number }> }>(
      '/api/rules/pf1e/categories'
    ),

  searchPf1eRules: (params: {
    q?: string;
    category?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.category) qs.set('category', params.category);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    return jsonRequest<{ rules: Pf1eRuleSummary[]; total: number }>(
      `/api/rules/pf1e?${qs.toString()}`
    );
  },

  getPf1eRule: (idOrSlug: number | string) =>
    jsonRequest<{ rule: Pf1eRuleDetail }>(
      `/api/rules/pf1e/${encodeURIComponent(String(idOrSlug))}`
    ),

  getPf1eTree: (parent = '', depth?: number) => {
    const qs = new URLSearchParams();
    if (parent) qs.set('parent', parent);
    if (depth && depth > 1) qs.set('depth', String(depth));
    const query = qs.toString();
    return jsonRequest<{
      nodes: Pf1eCodexNode[];
      sublayers?: Record<string, Pf1eCodexNode[]>;
    }>(`/api/rules/pf1e/tree${query ? `?${query}` : ''}`);
  },

  createPf1eRule: (payload: {
    title: string;
    category: string;
    subcategory?: string;
    summary?: string;
    contentHtml?: string;
    structured?: Record<string, unknown>;
  }) =>
    jsonRequest<{ rule: Pf1eRuleDetail }>('/api/rules/pf1e', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePf1eRule: (
    id: number,
    payload: {
      title?: string;
      category?: string;
      subcategory?: string;
      summary?: string;
      contentHtml?: string;
      structured?: Record<string, unknown>;
    }
  ) =>
    jsonRequest<{ rule: Pf1eRuleDetail }>(`/api/rules/pf1e/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deletePf1eRule: (id: number) =>
    jsonRequest<{ ok: boolean }>(`/api/rules/pf1e/${id}`, {
      method: 'DELETE',
    }),

  getPf1eCatalogSources: () =>
    jsonRequest<Pf1eCatalogSources>('/api/rules/pf1e/catalog/sources'),

  getPf1eCatalog: (
    kind: string,
    filters?: {
      q?: string;
      publishers?: string[];
      includeBooks?: string[];
      excludeBooks?: string[];
      includeTags?: string[];
      excludeTags?: string[];
      limit?: number;
    }
  ) => {
    const qs = new URLSearchParams();
    if (filters?.q) qs.set('q', filters.q);
    if (filters?.publishers && filters.publishers.length > 0) {
      qs.set('publishers', filters.publishers.join(','));
    }
    if (filters?.includeBooks && filters.includeBooks.length > 0) {
      qs.set('includeBooks', filters.includeBooks.join(','));
    }
    if (filters?.excludeBooks && filters.excludeBooks.length > 0) {
      qs.set('excludeBooks', filters.excludeBooks.join(','));
    }
    if (filters?.includeTags && filters.includeTags.length > 0) {
      qs.set('includeTags', filters.includeTags.join(','));
    }
    if (filters?.excludeTags && filters.excludeTags.length > 0) {
      qs.set('excludeTags', filters.excludeTags.join(','));
    }
    if (filters?.limit) qs.set('limit', String(filters.limit));
    const qstr = qs.toString();
    return jsonRequest<{ items: Pf1eCatalogItem[] }>(
      `/api/rules/pf1e/catalog/${encodeURIComponent(kind)}${qstr ? `?${qstr}` : ''}`
    );
  },

  listCharacters: (scope?: 'campaign' | 'vault', sceneId?: number | null) => {
    const qs = new URLSearchParams();
    if (scope === 'vault') qs.set('scope', 'vault');
    if (typeof sceneId === 'number' && sceneId > 0) {
      qs.set('sceneId', String(sceneId));
    }
    const q = qs.toString();
    return jsonRequest<{ characters: Pf1eCharacter[] }>(
      `/api/characters${q ? `?${q}` : ''}`
    );
  },

  linkCharacterToCampaign: (
    characterId: number,
    campaignId: number,
    category: CharacterCategory = 'pc'
  ) =>
    jsonRequest<{ ok: boolean }>(`/api/characters/${characterId}/campaigns`, {
      method: 'POST',
      body: JSON.stringify({ campaignId, category }),
    }),

  unlinkCharacterFromCampaign: (characterId: number, campaignId: number) =>
    jsonRequest<{ ok: boolean }>(
      `/api/characters/${characterId}/campaigns/${campaignId}`,
      { method: 'DELETE' }
    ),

  cloneCharacter: (
    characterId: number,
    payload: {
      name: string;
      category?: CharacterCategory;
      campaignId?: number | null;
    }
  ) =>
    jsonRequest<{ character: Pf1eCharacter }>(
      `/api/characters/${characterId}/clone`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  importHeroLabFile: async (
    file: File,
    options?: {
      category?: CharacterCategory;
      campaignId?: number | null;
      includeMinions?: boolean;
    }
  ): Promise<{ characters: Pf1eCharacter[]; importedCount: number }> => {
    const qs = new URLSearchParams();
    qs.set('filename', file.name);
    if (options?.category) qs.set('category', options.category);
    if (options?.campaignId) qs.set('campaignId', String(options.campaignId));
    if (options?.includeMinions !== undefined) {
      qs.set('includeMinions', String(options.includeMinions));
    }
    const res = await fetch(`/api/characters/import-herolab?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      credentials: 'same-origin',
      body: file,
    });
    const data = (await res.json().catch(() => ({}))) as {
      characters?: Pf1eCharacter[];
      importedCount?: number;
      error?: string;
    };
    if (!res.ok || !data.characters) {
      throw new Error(data.error || `Hero Lab import failed (${res.status})`);
    }
    return {
      characters: data.characters,
      importedCount: data.importedCount ?? data.characters.length,
    };
  },

  getCharacter: (id: number) =>
    jsonRequest<{ character: Pf1eCharacter }>(`/api/characters/${id}`),

  createCharacter: (
    payload: Partial<Pf1eCharacter>,
    sceneId?: number | null
  ) =>
    jsonRequest<{ character: Pf1eCharacter }>('/api/characters', {
      method: 'POST',
      body: JSON.stringify(
        typeof sceneId === 'number' && sceneId > 0
          ? { ...payload, sceneId }
          : payload
      ),
    }),

  updateCharacter: (id: number, payload: Partial<Pf1eCharacter>) =>
    jsonRequest<{ character: Pf1eCharacter }>(`/api/characters/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteCharacter: (id: number, sceneId?: number | null) => {
    const qs =
      typeof sceneId === 'number' && sceneId > 0 ? `?sceneId=${sceneId}` : '';
    return jsonRequest<{ ok: boolean }>(`/api/characters/${id}${qs}`, {
      method: 'DELETE',
    });
  },

  uploadAvatar: async (file: File): Promise<{ url: string }> => {
    const res = await fetch('/api/avatars/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    if (!res.ok) throw new Error('Avatar upload failed');
    return (await res.json()) as { url: string };
  },

  importBestiaryCharacter: (
    ruleId: number,
    category: CharacterCategory = 'mob',
    sceneId?: number | null
  ) =>
    jsonRequest<{ character: Pf1eCharacter }>(
      '/api/characters/import-bestiary',
      {
        method: 'POST',
        body: JSON.stringify(
          typeof sceneId === 'number' && sceneId > 0
            ? { ruleId, category, sceneId }
            : { ruleId, category }
        ),
      }
    ),

  deleteRule: (key: string) =>
    jsonRequest<{ ok: boolean }>(`/api/rules/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),

  listChat: () => jsonRequest<{ messages: ChatMessage[] }>('/api/chat'),

  sendChat: (message: string, senderName?: string) =>
    jsonRequest<{ message: ChatMessage }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message, senderName }),
    }),

  clearChat: () =>
    jsonRequest<{ ok: boolean }>('/api/chat', {
      method: 'DELETE',
    }),

  archiveChat: (payload?: {
    title?: string;
    localDate?: string;
    tzOffsetMinutes?: number;
  }) =>
    jsonRequest<{
      archive: {
        id: number;
        ruleId: number;
        nodePath: string;
        title: string;
        summary: string;
        messageCount: number;
        createdAt: string;
      };
    }>('/api/chat/archive', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  renameChatArchive: (id: number, title: string) =>
    jsonRequest<{ ok: boolean; id: number; title: string }>(
      `/api/chat/archives/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      }
    ),

  deleteChatArchive: (id: number) =>
    jsonRequest<{ ok: boolean }>(`/api/chat/archives/${id}`, {
      method: 'DELETE',
    }),

  // GM Handouts & Virtual File System
  listHandouts: () => jsonRequest<{ handouts: HandoutItem[] }>('/api/handouts'),

  createHandoutFolder: (payload: {
    name: string;
    parentId?: number | null;
    visibleToPlayers?: boolean;
  }) =>
    jsonRequest<{ handout: HandoutItem }>('/api/handouts/folder', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createHandoutNote: (payload: {
    name: string;
    fileKind?: 'text' | 'log';
    textContent?: string;
    parentId?: number | null;
    visibleToPlayers?: boolean;
  }) =>
    jsonRequest<{ handout: HandoutItem }>('/api/handouts/note', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createHandoutFromUrl: (payload: {
    url: string;
    name?: string;
    parentId?: number | null;
    visibleToPlayers?: boolean;
    fileKind?: HandoutFileKind;
    downloadToServer?: boolean;
  }) =>
    jsonRequest<{ handout: HandoutItem }>('/api/handouts/url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  uploadHandoutFile: async (
    file: File,
    options?: {
      parentId?: number | null;
      visibleToPlayers?: boolean;
    }
  ): Promise<{ handout: HandoutItem }> => {
    const qs = new URLSearchParams({ name: file.name });
    if (options?.parentId !== undefined && options.parentId !== null) {
      qs.set('parentId', String(options.parentId));
    }
    if (options?.visibleToPlayers !== undefined) {
      qs.set('visibleToPlayers', String(Boolean(options.visibleToPlayers)));
    }
    const res = await fetch(`/api/handouts/upload?${qs.toString()}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    const data = (await res.json().catch(() => ({}))) as {
      handout?: HandoutItem;
      error?: string;
    };
    if (!res.ok || !data.handout) {
      throw new Error(data.error || `Handout upload failed (${res.status})`);
    }
    return { handout: data.handout };
  },

  updateHandout: (
    id: number,
    payload: {
      name?: string;
      parentId?: number | null;
      visibleToPlayers?: boolean;
      cascadeToChildren?: boolean;
      textContent?: string;
      externalUrl?: string | null;
      sortOrder?: number;
      tags?: string;
      fileKind?: HandoutFileKind;
    }
  ) =>
    jsonRequest<{ handout: HandoutItem }>(`/api/handouts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  replaceHandoutFile: async (
    id: number,
    file: File
  ): Promise<{ handout: HandoutItem }> => {
    const qs = new URLSearchParams({ name: file.name });
    const res = await fetch(`/api/handouts/${id}/file?${qs.toString()}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    const data = (await res.json().catch(() => ({}))) as {
      handout?: HandoutItem;
      error?: string;
    };
    if (!res.ok || !data.handout) {
      throw new Error(data.error || `File replacement failed (${res.status})`);
    }
    return { handout: data.handout };
  },

  useHandoutAsMap: (id: number) =>
    jsonRequest<{ mapId: number; name: string; mime: string }>(
      `/api/handouts/${id}/use-as-map`,
      {
        method: 'POST',
      }
    ),

  bulkHandouts: (payload: {
    ids: number[];
    action: 'move' | 'visibility' | 'delete';
    parentId?: number | null;
    visibleToPlayers?: boolean;
  }) =>
    jsonRequest<{ ok: boolean; deletedIds?: number[] }>('/api/handouts/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteHandout: (id: number) =>
    jsonRequest<{ ok: boolean; deletedIds: number[] }>(`/api/handouts/${id}`, {
      method: 'DELETE',
    }),

  // Automation Media Assets (VFX / SFX / Handout Media)
  listAutomationAssets: () =>
    jsonRequest<{ assets: AutomationAsset[] }>('/api/automation-assets'),

  uploadAutomationAsset: async (
    file: File,
    options?: {
      name?: string;
      kind?: AutomationAssetKind;
    }
  ): Promise<{ asset: AutomationAsset }> => {
    const qs = new URLSearchParams({ name: options?.name || file.name });
    if (options?.kind) {
      qs.set('kind', options.kind);
    }
    const res = await fetch(`/api/automation-assets/upload?${qs.toString()}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    const data = (await res.json().catch(() => ({}))) as {
      asset?: AutomationAsset;
      error?: string;
    };
    if (!res.ok || !data.asset) {
      throw new Error(data.error || `Asset upload failed (${res.status})`);
    }
    return { asset: data.asset };
  },

  createAutomationAssetFromUrl: (payload: {
    url: string;
    name?: string;
    kind?: AutomationAssetKind;
    downloadToServer?: boolean;
  }) =>
    jsonRequest<{ asset: AutomationAsset }>('/api/automation-assets/url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAutomationAsset: (
    id: number,
    payload: {
      name?: string;
      kind?: AutomationAssetKind;
    }
  ) =>
    jsonRequest<{ asset: AutomationAsset }>(`/api/automation-assets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteAutomationAsset: (id: number) =>
    jsonRequest<{ ok: boolean }>(`/api/automation-assets/${id}`, {
      method: 'DELETE',
    }),
};
