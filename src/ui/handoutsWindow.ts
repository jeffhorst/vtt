import { api } from '../api';
import { runtime } from '../state';
import { sendSyncAction } from '../sync';
import type {
  FloatingWindowInstance,
  HandoutFileKind,
  HandoutItem,
} from '../types';
import { createFloatingWindow } from './floatingWindow';

export interface HandoutsController {
  win: FloatingWindowInstance;
  refresh: () => Promise<void>;
  launchHandout: (
    itemOrId: HandoutItem | number,
    options?: {
      x?: number;
      y?: number;
      broadcastToPlayers?: boolean;
      fromBattlemapDrop?: boolean;
    }
  ) => Promise<void>;
  closeLaunchedHandout: (handoutId: number) => void;
  closeAllLaunchedHandouts: () => void;
  getHandoutById: (id: number) => HandoutItem | undefined;
  getAllItems: () => HandoutItem[];
}

interface LaunchedViewerEntry {
  handoutId: number;
  win: FloatingWindowInstance;
  updateItem: (item: HandoutItem) => void;
}

type JournalCategoryFilter =
  | 'all'
  | 'maps'
  | 'avatars'
  | 'vfx'
  | 'audio'
  | 'docs'
  | 'revealed';

const KIND_META: Record<
  HandoutFileKind,
  { icon: string; badge: string; color: string }
> = {
  folder: { icon: '📁', badge: 'DIR', color: '#eab308' },
  image: { icon: '🖼', badge: 'IMG', color: '#38bdf8' },
  audio: { icon: '🔊', badge: 'AUD', color: '#a855f7' },
  video: { icon: '🎬', badge: 'VID', color: '#f43f5e' },
  text: { icon: '📄', badge: 'TXT', color: '#94a3b8' },
  log: { icon: '📟', badge: 'LOG', color: '#22c55e' },
  gdoc: { icon: '📘', badge: 'GDOC', color: '#3b82f6' },
  gsheet: { icon: '📗', badge: 'SHEET', color: '#10b981' },
  gslide: { icon: '📙', badge: 'SLIDE', color: '#f59e0b' },
  pdf: { icon: '📕', badge: 'PDF', color: '#ef4444' },
  url: { icon: '🔗', badge: 'WEB', color: '#6366f1' },
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isSafeHandoutUrl(rawUrl: string): boolean {
  const clean = rawUrl.trim();
  if (!clean) return false;
  if (clean.startsWith('/') && !clean.startsWith('//')) return true;
  return /^https?:\/\//i.test(clean);
}

/**
 * Converts Google Docs / Sheets / Slides / Drive share URLs into clean embeddable /preview URLs.
 */
function toEmbeddableUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!isSafeHandoutUrl(clean)) return 'about:blank';
  try {
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();

    // Google Docs / Sheets / Slides: /d/<ID>/edit or /d/<ID>/view -> /d/<ID>/preview
    if (host.includes('docs.google.com')) {
      const match = u.pathname.match(
        /^\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]+)/
      );
      if (match) {
        return `https://docs.google.com/${match[1]}/d/${match[2]}/preview`;
      }
    }

    // Google Drive file link: /file/d/<ID>/view -> /file/d/<ID>/preview
    if (host.includes('drive.google.com')) {
      const match = u.pathname.match(/^\/file\/d\/([a-zA-Z0-9_-]+)/);
      if (match) {
        return `https://drive.google.com/file/d/${match[1]}/preview`;
      }
    }

    // YouTube watch link -> embed
    if (
      (host === 'www.youtube.com' || host === 'youtube.com') &&
      u.pathname === '/watch'
    ) {
      const v = u.searchParams.get('v');
      if (v) return `https://www.youtube.com/embed/${v}`;
    }
    if (host === 'youtu.be' && u.pathname.length > 1) {
      return `https://www.youtube.com/embed/${u.pathname.slice(1)}`;
    }
  } catch {
    // return original
  }
  return clean;
}

function parseCsvRows(csvText: string): string[][] {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  return lines.map((line) => {
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  });
}

export function createHandoutsWindow(callbacks?: {
  onClose?: () => void;
  onUseAsMap?: (item: HandoutItem) => Promise<void> | void;
  onSetTokenAvatar?: (item: HandoutItem) => Promise<void> | void;
  onItemsChanged?: (items: HandoutItem[]) => void;
}): HandoutsController {
  const win = createFloatingWindow({
    title: 'Journal',
    x: Math.max(40, Math.round(window.innerWidth / 2 - 340)),
    y: 78,
    w: 680,
    h: 500,
    rotatable: true,
    collapsible: true,
    closable: true,
    defaultCollapsed: false,
    resizable: true,
    storageKey: 'handouts-explorer',
    onClose: () => callbacks?.onClose?.(),
  });
  win.setOpen(false);
  win.win.classList.add('handouts-explorer-win');

  let items: HandoutItem[] = [];
  let currentFolderId: number | null = null;
  let searchQuery = '';
  let categoryFilter: JournalCategoryFilter = 'all';
  let viewMode: 'list' | 'grid' = 'list';
  let autoShareOnDrop = true;
  let editingItemId: number | null = null;
  let renamingItemId: number | null = null;
  let previewAudioEl: HTMLAudioElement | null = null;
  let previewAudioItemId: number | null = null;
  const selectedIds = new Set<number>();
  const expandedFolders = new Set<number>();
  const launchedViewers = new Map<number, LaunchedViewerEntry>();

  const isGmUser = () =>
    runtime.currentUser?.role === 'gm' || Boolean(runtime.currentUser?.isAdmin);

  function parseTagList(raw?: string): string[] {
    if (!raw) return [];
    return raw
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  }

  function hasTag(item: HandoutItem, tag: string): boolean {
    return parseTagList(item.tags).includes(tag.toLowerCase());
  }

  function isInNamedAncestorFolder(
    item: HandoutItem,
    folderNameLower: string,
    byId: Map<number, HandoutItem>
  ): boolean {
    let cur = item.parentId !== null ? byId.get(item.parentId) : undefined;
    const seen = new Set<number>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.name.trim().toLowerCase() === folderNameLower) return true;
      cur = cur.parentId !== null ? byId.get(cur.parentId) : undefined;
    }
    return false;
  }

  function matchesCategoryFilter(
    item: HandoutItem,
    filter: JournalCategoryFilter,
    byId: Map<number, HandoutItem>
  ): boolean {
    if (filter === 'all') return true;
    if (item.nodeType === 'folder') return false;
    switch (filter) {
      case 'maps':
        return (
          Boolean(item.linkedMapId) ||
          hasTag(item, 'map') ||
          isInNamedAncestorFolder(item, 'maps', byId)
        );
      case 'avatars':
        return (
          Boolean(item.linkedAvatarFile) ||
          hasTag(item, 'avatar') ||
          isInNamedAncestorFolder(item, 'avatars', byId)
        );
      case 'vfx':
        return (
          hasTag(item, 'vfx') ||
          (Boolean(item.linkedAutomationAssetId) &&
            item.fileKind !== 'audio') ||
          (isInNamedAncestorFolder(item, 'vfx & audio', byId) &&
            (item.fileKind === 'image' || item.fileKind === 'video'))
        );
      case 'audio':
        return (
          item.fileKind === 'audio' ||
          hasTag(item, 'sfx') ||
          hasTag(item, 'audio')
        );
      case 'docs':
        return [
          'text',
          'log',
          'pdf',
          'gdoc',
          'gsheet',
          'gslide',
          'url',
        ].includes(item.fileKind);
      case 'revealed':
        return Boolean(item.visibleToPlayers);
      default:
        return true;
    }
  }

  // Root layout inside win.body
  const root = document.createElement('div');
  root.className = 'handouts-shell';

  // 1. GM Action Bar (Folder, Upload, URL/GDoc, + Note/Log, Auto-Share Toggle)
  const gmToolbar = document.createElement('div');
  gmToolbar.className = 'handouts-toolbar';

  const newFolderBtn = document.createElement('button');
  newFolderBtn.type = 'button';
  newFolderBtn.className = 'mini-btn';
  newFolderBtn.textContent = '+ Folder';
  newFolderBtn.title = 'Create new folder inside current folder';

  const uploadBtn = document.createElement('button');
  uploadBtn.type = 'button';
  uploadBtn.className = 'mini-btn';
  uploadBtn.textContent = '⬆ Upload Assets';
  uploadBtn.title =
    'Upload local files (Maps, Avatars, VFX, Audio, Images, Video, Notes, Logs, CSV, PDF)';

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.style.display = 'none';
  fileInput.accept =
    'image/*,audio/*,video/*,text/*,application/pdf,application/json,.log,.txt,.md,.csv,.json,.pdf,.webm,.mp4,.m4v,.mp3,.wav,.ogg';

  const urlDrawerBtn = document.createElement('button');
  urlDrawerBtn.type = 'button';
  urlDrawerBtn.className = 'mini-btn';
  urlDrawerBtn.textContent = '🔗 Load URL / Doc';
  urlDrawerBtn.title =
    'Load asset or document from URL, Google Docs, Google Sheets, Google Slides, or PDF link';

  const noteDrawerBtn = document.createElement('button');
  noteDrawerBtn.type = 'button';
  noteDrawerBtn.className = 'mini-btn';
  noteDrawerBtn.textContent = '+ Note / Log';
  noteDrawerBtn.title = 'Create an editable text note or log entry';

  const autoShareLabel = document.createElement('label');
  autoShareLabel.className = 'handouts-autoshare-toggle';
  autoShareLabel.title =
    'When checked, dragging a Journal entry onto the battlemap also reveals and pops it open on all players screens';
  const autoShareCheck = document.createElement('input');
  autoShareCheck.type = 'checkbox';
  autoShareCheck.checked = autoShareOnDrop;
  autoShareCheck.addEventListener('change', () => {
    autoShareOnDrop = autoShareCheck.checked;
  });
  const autoShareSpan = document.createElement('span');
  autoShareSpan.textContent = 'Share on Map Drop';
  autoShareLabel.append(autoShareCheck, autoShareSpan);

  gmToolbar.append(
    newFolderBtn,
    uploadBtn,
    fileInput,
    urlDrawerBtn,
    noteDrawerBtn,
    autoShareLabel
  );

  // 1b. Collapsible Inline Drawer for New Folder
  const folderDrawer = document.createElement('form');
  folderDrawer.className = 'handouts-drawer';
  folderDrawer.style.display = 'none';
  folderDrawer.innerHTML = `
    <div class="panel-row" style="gap:6px;">
      <input id="handout-folder-name-in" class="vtt-input" type="text" placeholder="Folder name..." style="flex:1;" />
      <label class="handouts-autoshare-toggle" title="Make visible to players immediately">
        <input id="handout-folder-vis-in" type="checkbox" />
        <span>Revealed</span>
      </label>
      <button class="mini-btn" type="submit">Create</button>
      <button id="handout-folder-cancel" class="mini-btn" type="button">Cancel</button>
    </div>
  `;

  // 1c. Collapsible Inline Drawer for Load URL / Google Docs / Sheets
  const urlDrawer = document.createElement('form');
  urlDrawer.className = 'handouts-drawer';
  urlDrawer.style.display = 'none';
  urlDrawer.innerHTML = `
    <div class="panel-row" style="gap:6px;">
      <input id="handout-url-in" class="vtt-input" type="url" placeholder="https://docs.google.com/... or media/file URL..." style="flex:2;min-width:0;" required />
      <input id="handout-url-name-in" class="vtt-input" type="text" placeholder="Optional title..." style="flex:1;min-width:0;" />
    </div>
    <div class="panel-row" style="gap:8px;justify-content:space-between;flex-wrap:wrap;">
      <div class="panel-row" style="gap:10px;flex-wrap:wrap;">
        <label class="handouts-autoshare-toggle" title="Download a local copy to the VTT server (for direct images, audio, video, text, logs)">
          <input id="handout-url-download-in" type="checkbox" checked />
          <span>Save copy to server</span>
        </label>
        <label class="handouts-autoshare-toggle" title="Reveal to players and launch window immediately">
          <input id="handout-url-vis-in" type="checkbox" />
          <span>Reveal to Players</span>
        </label>
      </div>
      <div class="panel-row" style="gap:4px;">
        <button class="mini-btn" type="submit">Load URL</button>
        <button id="handout-url-cancel" class="mini-btn" type="button">Cancel</button>
      </div>
    </div>
  `;

  // 1d. Collapsible Inline Drawer for Create Note / Log
  const noteDrawer = document.createElement('form');
  noteDrawer.className = 'handouts-drawer';
  noteDrawer.style.display = 'none';
  noteDrawer.innerHTML = `
    <div class="panel-row" style="gap:6px;">
      <input id="handout-note-name-in" class="vtt-input" type="text" placeholder="Title (e.g. Journal Entry.txt or Terminal.log)..." style="flex:1;" />
      <select id="handout-note-kind-in" class="vtt-select" style="width:110px;">
        <option value="text">Text / Note</option>
        <option value="log">Log (.log)</option>
      </select>
      <label class="handouts-autoshare-toggle">
        <input id="handout-note-vis-in" type="checkbox" />
        <span>Reveal</span>
      </label>
    </div>
    <textarea id="handout-note-body-in" class="vtt-input handouts-textarea" rows="4" placeholder="Write or paste journal text / log lines here..."></textarea>
    <div class="panel-row" style="justify-content:flex-end;gap:4px;">
      <button class="mini-btn" type="submit">Save Entry</button>
      <button id="handout-note-cancel" class="mini-btn" type="button">Cancel</button>
    </div>
  `;

  // 1e. Collapsible Inline Drawer for Editing an Existing Asset / Entry
  const editDrawer = document.createElement('form');
  editDrawer.className = 'handouts-drawer journal-edit-drawer';
  editDrawer.style.display = 'none';

  const replaceFileInput = document.createElement('input');
  replaceFileInput.type = 'file';
  replaceFileInput.style.display = 'none';
  replaceFileInput.accept =
    'image/*,audio/*,video/*,text/*,application/pdf,application/json,.log,.txt,.md,.csv,.json,.pdf,.webm,.mp4,.m4v,.mp3,.wav,.ogg';

  // 2. Category Filter Bar + View Mode Toggle
  const filterBar = document.createElement('div');
  filterBar.className = 'journal-filter-bar';

  const filterTabsWrap = document.createElement('div');
  filterTabsWrap.className = 'journal-filter-tabs';

  const FILTER_DEFS: Array<{ key: JournalCategoryFilter; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'maps', label: '🗺 Maps' },
    { key: 'avatars', label: '👤 Avatars' },
    { key: 'vfx', label: '✨ VFX' },
    { key: 'audio', label: '🔊 Audio' },
    { key: 'docs', label: '📄 Notes & Docs' },
    { key: 'revealed', label: '👁 Revealed' },
  ];

  const filterBtns = new Map<JournalCategoryFilter, HTMLButtonElement>();
  for (const def of FILTER_DEFS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mini-btn mini-btn-xs journal-filter-btn ${
      categoryFilter === def.key ? 'active' : ''
    }`;
    btn.textContent = def.label;
    btn.addEventListener('click', () => {
      categoryFilter = def.key;
      for (const [k, b] of filterBtns) {
        b.classList.toggle('active', k === categoryFilter);
      }
      renderExplorer();
    });
    filterBtns.set(def.key, btn);
    filterTabsWrap.appendChild(btn);
  }

  const viewToggleBtn = document.createElement('button');
  viewToggleBtn.type = 'button';
  viewToggleBtn.className = 'mini-btn mini-btn-xs';
  viewToggleBtn.textContent = '⊞ Grid';
  viewToggleBtn.title = 'Toggle between List view and visual Grid view';
  viewToggleBtn.addEventListener('click', () => {
    viewMode = viewMode === 'list' ? 'grid' : 'list';
    viewToggleBtn.textContent = viewMode === 'list' ? '⊞ Grid' : '☰ List';
    viewToggleBtn.classList.toggle('active', viewMode === 'grid');
    renderFolderContents();
  });

  filterBar.append(filterTabsWrap, viewToggleBtn);

  // 2b. Bulk Selection Action Bar (shown when selectedIds.size > 0 for GM)
  const bulkBar = document.createElement('div');
  bulkBar.className = 'journal-bulk-bar';
  bulkBar.style.display = 'none';

  // 3. Navigation Bar: Breadcrumbs + Search Filter + Status
  const navBar = document.createElement('div');
  navBar.className = 'handouts-navbar';

  const breadcrumbsEl = document.createElement('div');
  breadcrumbsEl.className = 'handouts-breadcrumbs';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'vtt-input handouts-search';
  searchInput.placeholder = 'Search by name, tag, or type...';
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    renderExplorer();
  });

  navBar.append(breadcrumbsEl, searchInput);

  const statusLine = document.createElement('div');
  statusLine.className = 'vtt-status-text handouts-status';
  statusLine.style.display = 'none';

  function setStatus(msg: string, isErr = false): void {
    statusLine.textContent = msg;
    statusLine.classList.toggle('error', isErr);
    statusLine.style.display = msg ? 'block' : 'none';
    if (msg && !isErr) {
      setTimeout(() => {
        if (statusLine.textContent === msg) {
          statusLine.style.display = 'none';
        }
      }, 3400);
    }
  }

  // 4. Split Body: Left Folder Tree + Right Folder Contents
  const splitWrap = document.createElement('div');
  splitWrap.className = 'handouts-split';

  const treePane = document.createElement('div');
  treePane.className = 'handouts-tree-pane';

  const listPane = document.createElement('div');
  listPane.className = 'handouts-list-pane';

  splitWrap.append(treePane, listPane);
  root.append(
    gmToolbar,
    folderDrawer,
    urlDrawer,
    noteDrawer,
    editDrawer,
    replaceFileInput,
    filterBar,
    bulkBar,
    navBar,
    statusLine,
    splitWrap
  );
  win.body.appendChild(root);

  function closeAllDrawers(): void {
    folderDrawer.style.display = 'none';
    urlDrawer.style.display = 'none';
    noteDrawer.style.display = 'none';
    editDrawer.style.display = 'none';
    editingItemId = null;
    newFolderBtn.classList.remove('active');
    urlDrawerBtn.classList.remove('active');
    noteDrawerBtn.classList.remove('active');
  }

  function resolveUploadDefaultFolderId(): number | null {
    if (currentFolderId !== null) return currentFolderId;
    if (categoryFilter === 'maps') {
      const f = items.find(
        (i) =>
          i.nodeType === 'folder' &&
          i.parentId === null &&
          i.name.trim().toLowerCase() === 'maps'
      );
      if (f) return f.id;
    } else if (categoryFilter === 'avatars') {
      const f = items.find(
        (i) =>
          i.nodeType === 'folder' &&
          i.parentId === null &&
          i.name.trim().toLowerCase() === 'avatars'
      );
      if (f) return f.id;
    } else if (categoryFilter === 'vfx' || categoryFilter === 'audio') {
      const f = items.find(
        (i) =>
          i.nodeType === 'folder' &&
          i.parentId === null &&
          i.name.trim().toLowerCase() === 'vfx & audio'
      );
      if (f) return f.id;
    }
    return null;
  }

  function resolveUploadDefaultTag(): string | undefined {
    if (categoryFilter === 'maps') return 'map';
    if (categoryFilter === 'avatars') return 'avatar';
    if (categoryFilter === 'vfx') return 'vfx';
    if (categoryFilter === 'audio') return 'sfx';
    return undefined;
  }

  /**
   * Toggles an item's player visibility.
   * When a file is changed from Hidden -> Revealed, it automatically pops open on all players' screens.
   * When changed from Revealed -> Hidden, it automatically closes on all players' screens.
   */
  async function toggleItemVisibility(item: HandoutItem): Promise<void> {
    const nextVis = !item.visibleToPlayers;
    try {
      const { handout } = await api.updateHandout(item.id, {
        visibleToPlayers: nextVis,
        cascadeToChildren: true,
      });
      await refresh();

      if (nextVis) {
        if (handout.nodeType === 'file') {
          await launchHandout(handout, { broadcastToPlayers: true });
          setStatus(
            `Revealed "${handout.name}" and launched on players' screens.`
          );
        } else {
          setStatus(`Revealed folder "${handout.name}" to players.`);
        }
      } else {
        if (handout.nodeType === 'file') {
          sendSyncAction({
            action: 'handout:close',
            handoutId: handout.id,
          });
          setStatus(`Hid "${handout.name}" and closed on players' screens.`);
        } else {
          for (const child of items) {
            if (
              child.nodeType === 'file' &&
              isDescendantFolder(child.parentId, handout.id)
            ) {
              sendSyncAction({
                action: 'handout:close',
                handoutId: child.id,
              });
            }
          }
          setStatus(`Hid folder "${handout.name}" from players.`);
        }
      }
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : 'Failed to toggle visibility',
        true
      );
    }
  }

  function openEditDrawerForItem(item: HandoutItem): void {
    closeAllDrawers();
    editingItemId = item.id;
    editDrawer.style.display = 'flex';
    editDrawer.textContent = '';

    const isFolder = item.nodeType === 'folder';

    const headerRow = document.createElement('div');
    headerRow.className = 'panel-row';
    headerRow.style.justifyContent = 'space-between';
    const titleEl = document.createElement('span');
    titleEl.className = 'panel-label';
    titleEl.style.color = 'var(--text-gold)';
    titleEl.textContent = `✎ Edit ${isFolder ? 'Folder' : 'Asset'}: ${item.name}`;
    headerRow.appendChild(titleEl);

    // Row 1: Name + Folder location
    const row1 = document.createElement('div');
    row1.className = 'panel-row';
    row1.style.gap = '6px';

    const nameIn = document.createElement('input');
    nameIn.type = 'text';
    nameIn.className = 'vtt-input';
    nameIn.style.flex = '2';
    nameIn.value = item.name;
    nameIn.placeholder = 'Asset / entry name...';
    nameIn.required = true;

    const folderSelect = document.createElement('select');
    folderSelect.className = 'vtt-select';
    folderSelect.style.flex = '1';
    folderSelect.title = 'Parent folder';

    const rootOpt = document.createElement('option');
    rootOpt.value = '';
    rootOpt.textContent = '📁 Root (/)';
    if (item.parentId === null) rootOpt.selected = true;
    folderSelect.appendChild(rootOpt);

    const folders = items.filter(
      (f) =>
        f.nodeType === 'folder' &&
        f.id !== item.id &&
        !(isFolder && isDescendantFolder(f.id, item.id))
    );
    for (const f of folders) {
      const opt = document.createElement('option');
      opt.value = String(f.id);
      opt.textContent = `📁 ${f.name}`;
      if (item.parentId === f.id) opt.selected = true;
      folderSelect.appendChild(opt);
    }

    row1.append(nameIn, folderSelect);
    editDrawer.append(headerRow, row1);

    let kindSelect: HTMLSelectElement | null = null;
    let tagsIn: HTMLInputElement | null = null;
    let urlIn: HTMLInputElement | null = null;
    let textIn: HTMLTextAreaElement | null = null;

    if (!isFolder) {
      // Row 2: File Kind + Tags + Quick Tag Chips
      const row2 = document.createElement('div');
      row2.className = 'panel-row';
      row2.style.gap = '6px';
      row2.style.flexWrap = 'wrap';

      kindSelect = document.createElement('select');
      kindSelect.className = 'vtt-select';
      kindSelect.style.width = '115px';
      kindSelect.title = 'Media / File Kind';
      const kinds: Array<{ v: HandoutFileKind; l: string }> = [
        { v: 'image', l: '🖼 Image' },
        { v: 'video', l: '🎬 Video' },
        { v: 'audio', l: '🔊 Audio' },
        { v: 'text', l: '📄 Text / Note' },
        { v: 'log', l: '📟 Log (.log)' },
        { v: 'pdf', l: '📕 PDF' },
        { v: 'gdoc', l: '📘 Google Doc' },
        { v: 'gsheet', l: '📗 Google Sheet' },
        { v: 'gslide', l: '📙 Google Slides' },
        { v: 'url', l: '🔗 Web Link' },
      ];
      for (const k of kinds) {
        const opt = document.createElement('option');
        opt.value = k.v;
        opt.textContent = k.l;
        if (item.fileKind === k.v) opt.selected = true;
        kindSelect.appendChild(opt);
      }

      tagsIn = document.createElement('input');
      tagsIn.type = 'text';
      tagsIn.className = 'vtt-input';
      tagsIn.style.flex = '1';
      tagsIn.style.minWidth = '140px';
      tagsIn.placeholder = 'Tags (e.g. map, avatar, vfx, sfx, boss)...';
      tagsIn.value = item.tags ?? '';

      const quickTagsWrap = document.createElement('div');
      quickTagsWrap.className = 'panel-row';
      quickTagsWrap.style.gap = '3px';
      for (const qt of ['map', 'avatar', 'vfx', 'sfx']) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mini-btn mini-btn-xs';
        chip.textContent = `+${qt}`;
        chip.title = `Toggle "${qt}" category tag`;
        chip.addEventListener('click', () => {
          if (!tagsIn) return;
          const current = parseTagList(tagsIn.value);
          const idx = current.indexOf(qt);
          if (idx >= 0) current.splice(idx, 1);
          else current.push(qt);
          tagsIn.value = current.join(', ');
        });
        quickTagsWrap.appendChild(chip);
      }

      row2.append(kindSelect, tagsIn, quickTagsWrap);
      editDrawer.appendChild(row2);

      // Row 3: External URL + Replace File from Disk
      const row3 = document.createElement('div');
      row3.className = 'panel-row';
      row3.style.gap = '6px';

      urlIn = document.createElement('input');
      urlIn.type = 'text';
      urlIn.className = 'vtt-input';
      urlIn.style.flex = '1';
      urlIn.placeholder = 'External URL (optional)...';
      urlIn.value = item.externalUrl ?? '';

      const replaceBtn = document.createElement('button');
      replaceBtn.type = 'button';
      replaceBtn.className = 'mini-btn';
      replaceBtn.textContent = '⬆ Replace File...';
      replaceBtn.title =
        'Upload a replacement file from disk without changing this entry ID';
      replaceBtn.addEventListener('click', () => {
        replaceFileInput.onchange = async () => {
          const f = replaceFileInput.files?.[0];
          replaceFileInput.value = '';
          if (!f) return;
          setStatus(`Replacing file for "${item.name}"...`);
          try {
            const { handout } = await api.replaceHandoutFile(item.id, f);
            setStatus(`Replaced file for "${handout.name}".`);
            await refresh();
            openEditDrawerForItem(handout);
          } catch (err) {
            setStatus(
              err instanceof Error ? err.message : 'File replacement failed',
              true
            );
          }
        };
        replaceFileInput.click();
      });

      row3.append(urlIn, replaceBtn);
      editDrawer.appendChild(row3);

      // Optional Text/Log body editor
      if (item.fileKind === 'text' || item.fileKind === 'log') {
        textIn = document.createElement('textarea');
        textIn.className = 'vtt-input handouts-textarea';
        textIn.rows = 4;
        textIn.placeholder = 'Text / log content...';
        textIn.value = item.textContent ?? '';
        editDrawer.appendChild(textIn);
      }
    }

    // Footer row: Visibility toggle + Save / Cancel
    const footerRow = document.createElement('div');
    footerRow.className = 'panel-row';
    footerRow.style.justifyContent = 'space-between';

    const visLabel = document.createElement('label');
    visLabel.className = 'handouts-autoshare-toggle';
    const visCheck = document.createElement('input');
    visCheck.type = 'checkbox';
    visCheck.checked = item.visibleToPlayers;
    const visSpan = document.createElement('span');
    visSpan.textContent = isFolder
      ? 'Revealed to Players'
      : 'Revealed to Players (launches window on reveal)';
    visLabel.append(visCheck, visSpan);

    const btnGroup = document.createElement('div');
    btnGroup.className = 'panel-row';
    btnGroup.style.gap = '4px';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'mini-btn';
    saveBtn.textContent = '💾 Save';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'mini-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', closeAllDrawers);

    btnGroup.append(saveBtn, cancelBtn);
    footerRow.append(visLabel, btnGroup);
    editDrawer.appendChild(footerRow);

    editDrawer.onsubmit = async (e) => {
      e.preventDefault();
      const nextName = nameIn.value.trim() || item.name;
      const nextParentId = folderSelect.value
        ? Number(folderSelect.value)
        : null;
      const wasVisible = item.visibleToPlayers;
      const nextVisible = visCheck.checked;

      try {
        const { handout } = await api.updateHandout(item.id, {
          name: nextName,
          parentId: nextParentId,
          visibleToPlayers: nextVisible,
          cascadeToChildren: isFolder,
          ...(kindSelect
            ? { fileKind: kindSelect.value as HandoutFileKind }
            : {}),
          ...(tagsIn ? { tags: tagsIn.value.trim() } : {}),
          ...(urlIn ? { externalUrl: urlIn.value.trim() || null } : {}),
          ...(textIn ? { textContent: textIn.value } : {}),
        });
        closeAllDrawers();
        await refresh();

        if (!wasVisible && nextVisible && handout.nodeType === 'file') {
          await launchHandout(handout, { broadcastToPlayers: true });
          setStatus(
            `Saved & revealed "${handout.name}" on players' screens.`
          );
        } else if (wasVisible && !nextVisible && handout.nodeType === 'file') {
          sendSyncAction({
            action: 'handout:close',
            handoutId: handout.id,
          });
          setStatus(`Saved & hid "${handout.name}" from players.`);
        } else {
          setStatus(`Saved changes to "${handout.name}".`);
        }
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Failed to update entry',
          true
        );
      }
    };

    nameIn.focus();
    nameIn.select();
  }

  newFolderBtn.addEventListener('click', () => {
    const opening = folderDrawer.style.display === 'none';
    closeAllDrawers();
    if (opening) {
      folderDrawer.style.display = 'flex';
      newFolderBtn.classList.add('active');
      const inp = folderDrawer.querySelector<HTMLInputElement>(
        '#handout-folder-name-in'
      );
      inp?.focus();
    }
  });

  folderDrawer
    .querySelector('#handout-folder-cancel')
    ?.addEventListener('click', closeAllDrawers);

  folderDrawer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameIn = folderDrawer.querySelector<HTMLInputElement>(
      '#handout-folder-name-in'
    )!;
    const visIn = folderDrawer.querySelector<HTMLInputElement>(
      '#handout-folder-vis-in'
    )!;
    const name = nameIn.value.trim() || 'New Folder';
    try {
      const { handout } = await api.createHandoutFolder({
        name,
        parentId: currentFolderId,
        visibleToPlayers: visIn.checked,
      });
      nameIn.value = '';
      expandedFolders.add(handout.id);
      if (currentFolderId !== null) expandedFolders.add(currentFolderId);
      closeAllDrawers();
      await refresh();
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : 'Failed to create folder',
        true
      );
    }
  });

  urlDrawerBtn.addEventListener('click', () => {
    const opening = urlDrawer.style.display === 'none';
    closeAllDrawers();
    if (opening) {
      urlDrawer.style.display = 'flex';
      urlDrawerBtn.classList.add('active');
      urlDrawer.querySelector<HTMLInputElement>('#handout-url-in')?.focus();
    }
  });

  urlDrawer
    .querySelector('#handout-url-cancel')
    ?.addEventListener('click', closeAllDrawers);

  urlDrawer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const urlIn =
      urlDrawer.querySelector<HTMLInputElement>('#handout-url-in')!;
    const nameIn = urlDrawer.querySelector<HTMLInputElement>(
      '#handout-url-name-in'
    )!;
    const dlIn = urlDrawer.querySelector<HTMLInputElement>(
      '#handout-url-download-in'
    )!;
    const visIn = urlDrawer.querySelector<HTMLInputElement>(
      '#handout-url-vis-in'
    )!;

    const url = urlIn.value.trim();
    if (!url) return;
    setStatus('Loading URL asset into Journal...');
    try {
      const targetParentId = resolveUploadDefaultFolderId();
      const defaultTag = resolveUploadDefaultTag();
      const { handout } = await api.createHandoutFromUrl({
        url,
        name: nameIn.value.trim() || undefined,
        parentId: targetParentId,
        visibleToPlayers: visIn.checked,
        downloadToServer: dlIn.checked,
      });
      if (defaultTag) {
        await api.updateHandout(handout.id, { tags: defaultTag });
      }
      urlIn.value = '';
      nameIn.value = '';
      const shouldRevealLaunch = visIn.checked;
      closeAllDrawers();
      await refresh();
      if (shouldRevealLaunch) {
        await launchHandout(handout.id, { broadcastToPlayers: true });
        setStatus(`Loaded and revealed "${handout.name}" to players.`);
      } else {
        setStatus(`Loaded "${handout.name}" into Journal.`);
      }
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : 'Failed to load URL',
        true
      );
    }
  });

  noteDrawerBtn.addEventListener('click', () => {
    const opening = noteDrawer.style.display === 'none';
    closeAllDrawers();
    if (opening) {
      noteDrawer.style.display = 'flex';
      noteDrawerBtn.classList.add('active');
      noteDrawer
        .querySelector<HTMLInputElement>('#handout-note-name-in')
        ?.focus();
    }
  });

  noteDrawer
    .querySelector('#handout-note-cancel')
    ?.addEventListener('click', closeAllDrawers);

  noteDrawer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameIn = noteDrawer.querySelector<HTMLInputElement>(
      '#handout-note-name-in'
    )!;
    const kindIn = noteDrawer.querySelector<HTMLSelectElement>(
      '#handout-note-kind-in'
    )!;
    const visIn = noteDrawer.querySelector<HTMLInputElement>(
      '#handout-note-vis-in'
    )!;
    const bodyIn = noteDrawer.querySelector<HTMLTextAreaElement>(
      '#handout-note-body-in'
    )!;

    const kind = kindIn.value === 'log' ? 'log' : 'text';
    const name =
      nameIn.value.trim() || (kind === 'log' ? 'Session.log' : 'New Note.txt');
    const shouldRevealLaunch = visIn.checked;
    try {
      const { handout } = await api.createHandoutNote({
        name,
        fileKind: kind,
        textContent: bodyIn.value,
        parentId: currentFolderId,
        visibleToPlayers: shouldRevealLaunch,
      });
      nameIn.value = '';
      bodyIn.value = '';
      closeAllDrawers();
      await refresh();
      if (shouldRevealLaunch) {
        await launchHandout(handout, { broadcastToPlayers: true });
        setStatus(`Created & revealed "${name}" on players' screens.`);
      } else {
        setStatus(`Created "${name}".`);
      }
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : 'Failed to create entry',
        true
      );
    }
  });

  async function uploadFilesToFolder(
    fileList: FileList | File[],
    explicitFolderId?: number | null
  ): Promise<void> {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const targetFolderId =
      explicitFolderId !== undefined
        ? explicitFolderId
        : resolveUploadDefaultFolderId();
    const defaultTag = resolveUploadDefaultTag();

    setStatus(
      `Uploading ${files.length} file${files.length > 1 ? 's' : ''}...`
    );
    try {
      for (const f of files) {
        const { handout } = await api.uploadHandoutFile(f, {
          parentId: targetFolderId,
        });
        if (defaultTag) {
          await api.updateHandout(handout.id, { tags: defaultTag });
        }
      }
      setStatus(
        `Uploaded ${files.length} asset${files.length > 1 ? 's' : ''}.`
      );
      await refresh();
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : 'File upload failed',
        true
      );
    }
  }

  uploadBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      void uploadFilesToFolder(fileInput.files);
      fileInput.value = '';
    }
  });

  // Allow dropping OS files directly into listPane
  listPane.addEventListener('dragover', (e) => {
    if (
      isGmUser() &&
      e.dataTransfer &&
      e.dataTransfer.types.includes('Files') &&
      !e.dataTransfer.types.includes('application/x-vtt-handout')
    ) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      listPane.classList.add('drop-hover');
    }
  });
  listPane.addEventListener('dragleave', () => {
    listPane.classList.remove('drop-hover');
  });
  listPane.addEventListener('drop', (e) => {
    listPane.classList.remove('drop-hover');
    if (
      isGmUser() &&
      e.dataTransfer &&
      e.dataTransfer.files.length > 0 &&
      !e.dataTransfer.types.includes('application/x-vtt-handout')
    ) {
      e.preventDefault();
      e.stopPropagation();
      void uploadFilesToFolder(e.dataTransfer.files);
    }
  });

  function isDescendantFolder(
    candidateTargetId: number | null,
    draggedId: number
  ): boolean {
    if (candidateTargetId === null) return false;
    if (candidateTargetId === draggedId) return true;
    const byId = new Map(items.map((i) => [i.id, i]));
    let cur = byId.get(candidateTargetId);
    const seen = new Set<number>();
    while (cur) {
      if (seen.has(cur.id)) return true;
      seen.add(cur.id);
      if (cur.id === draggedId) return true;
      cur = cur.parentId !== null ? byId.get(cur.parentId) : undefined;
    }
    return false;
  }

  function bindFolderDropTarget(
    el: HTMLElement,
    targetFolderId: number | null
  ): void {
    el.addEventListener('dragover', (e) => {
      if (!isGmUser()) return;
      if (!e.dataTransfer?.types.includes('application/x-vtt-handout')) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('folder-drop-target');
    });

    el.addEventListener('dragleave', () => {
      el.classList.remove('folder-drop-target');
    });

    el.addEventListener('drop', async (e) => {
      el.classList.remove('folder-drop-target');
      if (!isGmUser()) return;
      const raw = e.dataTransfer?.getData('application/x-vtt-handout');
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        const dragged = JSON.parse(raw) as HandoutItem;
        if (dragged.parentId === targetFolderId) return;
        if (
          dragged.nodeType === 'folder' &&
          isDescendantFolder(targetFolderId, dragged.id)
        ) {
          setStatus('Cannot move a folder into itself or its subfolder.', true);
          return;
        }
        await api.updateHandout(dragged.id, { parentId: targetFolderId });
        if (targetFolderId !== null) expandedFolders.add(targetFolderId);
        await refresh();
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Failed to move item',
          true
        );
      }
    });
  }

  function attachHandoutDragSource(el: HTMLElement, item: HandoutItem): void {
    if (!isGmUser()) {
      el.draggable = false;
      return;
    }
    el.draggable = true;
    el.addEventListener('dragstart', (e) => {
      if (!e.dataTransfer) return;
      e.stopPropagation();
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData('application/x-vtt-handout', JSON.stringify(item));
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
    });
  }

  function getBreadcrumbChain(folderId: number | null): HandoutItem[] {
    const byId = new Map(items.map((i) => [i.id, i]));
    const chain: HandoutItem[] = [];
    let cur = folderId !== null ? byId.get(folderId) : undefined;
    const seen = new Set<number>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId !== null ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  }

  function renderBulkBar(visibleItems: HandoutItem[]): void {
    if (!isGmUser() || selectedIds.size === 0) {
      bulkBar.style.display = 'none';
      bulkBar.textContent = '';
      return;
    }
    bulkBar.style.display = 'flex';
    bulkBar.textContent = '';

    const countSpan = document.createElement('span');
    countSpan.className = 'panel-label';
    countSpan.style.fontSize = '11px';
    countSpan.style.color = 'var(--text-gold)';
    countSpan.textContent = `${selectedIds.size} selected`;

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'mini-btn mini-btn-xs';
    allBtn.textContent = 'Select All';
    allBtn.addEventListener('click', () => {
      for (const vi of visibleItems) selectedIds.add(vi.id);
      renderFolderContents();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'mini-btn mini-btn-xs';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', () => {
      selectedIds.clear();
      renderFolderContents();
    });

    const moveSelect = document.createElement('select');
    moveSelect.className = 'vtt-select';
    moveSelect.style.fontSize = '11px';
    moveSelect.style.padding = '2px 6px';
    moveSelect.style.maxWidth = '130px';
    const rootOpt = document.createElement('option');
    rootOpt.value = '';
    rootOpt.textContent = 'Move to: Root (/)';
    moveSelect.appendChild(rootOpt);
    for (const f of items.filter((i) => i.nodeType === 'folder')) {
      if (selectedIds.has(f.id)) continue;
      const opt = document.createElement('option');
      opt.value = String(f.id);
      opt.textContent = `📁 ${f.name}`;
      moveSelect.appendChild(opt);
    }

    const moveBtn = document.createElement('button');
    moveBtn.type = 'button';
    moveBtn.className = 'mini-btn mini-btn-xs';
    moveBtn.textContent = 'Move';
    moveBtn.addEventListener('click', async () => {
      const ids = Array.from(selectedIds);
      const targetParentId = moveSelect.value ? Number(moveSelect.value) : null;
      try {
        await api.bulkHandouts({
          ids,
          action: 'move',
          parentId: targetParentId,
        });
        selectedIds.clear();
        setStatus(`Moved ${ids.length} item${ids.length === 1 ? '' : 's'}.`);
        await refresh();
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Bulk move failed',
          true
        );
      }
    });

    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.className = 'mini-btn mini-btn-xs';
    revealBtn.textContent = '👁 Reveal';
    revealBtn.title = 'Reveal selected items and launch on players screens';
    revealBtn.addEventListener('click', async () => {
      const ids = Array.from(selectedIds);
      try {
        await api.bulkHandouts({
          ids,
          action: 'visibility',
          visibleToPlayers: true,
        });
        selectedIds.clear();
        await refresh();
        for (const id of ids) {
          const it = items.find((i) => i.id === id);
          if (it && it.nodeType === 'file') {
            await launchHandout(it, { broadcastToPlayers: true });
          }
        }
        setStatus(
          `Revealed ${ids.length} item${ids.length === 1 ? '' : 's'} to players.`
        );
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Bulk reveal failed',
          true
        );
      }
    });

    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'mini-btn mini-btn-xs';
    hideBtn.textContent = '🚫 Hide';
    hideBtn.title = 'Hide selected items and close on players screens';
    hideBtn.addEventListener('click', async () => {
      const ids = Array.from(selectedIds);
      try {
        await api.bulkHandouts({
          ids,
          action: 'visibility',
          visibleToPlayers: false,
        });
        for (const id of ids) {
          sendSyncAction({ action: 'handout:close', handoutId: id });
        }
        selectedIds.clear();
        await refresh();
        setStatus(
          `Hid ${ids.length} item${ids.length === 1 ? '' : 's'} from players.`
        );
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Bulk hide failed',
          true
        );
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-danger-x';
    delBtn.style.height = '22px';
    delBtn.style.padding = '0 8px';
    delBtn.style.fontSize = '11px';
    delBtn.textContent = `🗑 Delete (${selectedIds.size})`;
    delBtn.addEventListener('click', async () => {
      const ids = Array.from(selectedIds);
      try {
        const { deletedIds } = await api.bulkHandouts({
          ids,
          action: 'delete',
        });
        for (const did of deletedIds ?? ids) {
          closeLaunchedHandout(did);
          selectedIds.delete(did);
        }
        selectedIds.clear();
        setStatus(`Deleted ${ids.length} item${ids.length === 1 ? '' : 's'}.`);
        await refresh();
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Bulk delete failed',
          true
        );
      }
    });

    bulkBar.append(
      countSpan,
      allBtn,
      clearBtn,
      moveSelect,
      moveBtn,
      revealBtn,
      hideBtn,
      delBtn
    );
  }

  function renderBreadcrumbs(): void {
    breadcrumbsEl.textContent = '';

    const rootCrumb = document.createElement('button');
    rootCrumb.type = 'button';
    rootCrumb.className = `handouts-crumb ${
      currentFolderId === null && !searchQuery && categoryFilter === 'all'
        ? 'active'
        : ''
    }`;
    rootCrumb.textContent = '📁 Root';
    rootCrumb.addEventListener('click', () => {
      currentFolderId = null;
      searchQuery = '';
      searchInput.value = '';
      categoryFilter = 'all';
      for (const [k, b] of filterBtns) b.classList.toggle('active', k === 'all');
      renderExplorer();
    });
    bindFolderDropTarget(rootCrumb, null);
    breadcrumbsEl.appendChild(rootCrumb);

    if (categoryFilter !== 'all') {
      const sep = document.createElement('span');
      sep.className = 'handouts-crumb-sep';
      sep.textContent = '▸';
      breadcrumbsEl.appendChild(sep);

      const filterCrumb = document.createElement('span');
      filterCrumb.className = 'handouts-crumb active';
      const def = FILTER_DEFS.find((d) => d.key === categoryFilter);
      filterCrumb.textContent = `Filter: ${def?.label ?? categoryFilter}`;
      breadcrumbsEl.appendChild(filterCrumb);
      return;
    }

    const chain = getBreadcrumbChain(currentFolderId);
    for (const folder of chain) {
      const sep = document.createElement('span');
      sep.className = 'handouts-crumb-sep';
      sep.textContent = '▸';
      breadcrumbsEl.appendChild(sep);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `handouts-crumb ${
        currentFolderId === folder.id && !searchQuery ? 'active' : ''
      }`;
      btn.textContent = `📁 ${folder.name}`;
      btn.addEventListener('click', () => {
        currentFolderId = folder.id;
        searchQuery = '';
        searchInput.value = '';
        renderExplorer();
      });
      bindFolderDropTarget(btn, folder.id);
      breadcrumbsEl.appendChild(btn);
    }
  }

  function renderFolderTree(): void {
    treePane.textContent = '';
    const folders = items.filter((i) => i.nodeType === 'folder');
    const byParent = new Map<number | null, HandoutItem[]>();
    for (const f of folders) {
      const list = byParent.get(f.parentId) ?? [];
      list.push(f);
      byParent.set(f.parentId, list);
    }

    const rootRow = document.createElement('div');
    rootRow.className = `handouts-tree-node ${
      currentFolderId === null && categoryFilter === 'all' ? 'active' : ''
    }`;
    rootRow.innerHTML = `<span class="handouts-tree-label">📁 Root (/)</span>`;
    rootRow.addEventListener('click', () => {
      currentFolderId = null;
      if (categoryFilter !== 'all') {
        categoryFilter = 'all';
        for (const [k, b] of filterBtns) {
          b.classList.toggle('active', k === 'all');
        }
      }
      renderExplorer();
    });
    bindFolderDropTarget(rootRow, null);
    treePane.appendChild(rootRow);

    const renderSubtree = (parentId: number | null, depth: number) => {
      const children = byParent.get(parentId) ?? [];
      for (const folder of children) {
        const hasSub = (byParent.get(folder.id)?.length ?? 0) > 0;
        const isExpanded = expandedFolders.has(folder.id);

        const row = document.createElement('div');
        row.className = `handouts-tree-node ${
          currentFolderId === folder.id && categoryFilter === 'all'
            ? 'active'
            : ''
        }`;
        row.style.paddingLeft = `${10 + depth * 14}px`;

        const toggleSpan = document.createElement('span');
        toggleSpan.className = 'handouts-tree-caret';
        toggleSpan.textContent = hasSub ? (isExpanded ? '▾' : '▸') : '•';
        toggleSpan.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!hasSub) return;
          if (expandedFolders.has(folder.id)) {
            expandedFolders.delete(folder.id);
          } else {
            expandedFolders.add(folder.id);
          }
          renderFolderTree();
        });

        const labelSpan = document.createElement('span');
        labelSpan.className = 'handouts-tree-label u-truncate';
        labelSpan.textContent = `📁 ${folder.name}`;
        labelSpan.title = folder.name;

        row.append(toggleSpan, labelSpan);

        if (isGmUser()) {
          const visDot = document.createElement('span');
          visDot.className = `handouts-vis-dot ${
            folder.visibleToPlayers ? 'visible' : 'hidden'
          }`;
          visDot.title = folder.visibleToPlayers
            ? 'Revealed to players'
            : 'Hidden from players';
          row.appendChild(visDot);
        }

        row.addEventListener('click', () => {
          currentFolderId = folder.id;
          expandedFolders.add(folder.id);
          if (categoryFilter !== 'all') {
            categoryFilter = 'all';
            for (const [k, b] of filterBtns) {
              b.classList.toggle('active', k === 'all');
            }
          }
          renderExplorer();
        });

        attachHandoutDragSource(row, folder);
        bindFolderDropTarget(row, folder.id);
        treePane.appendChild(row);

        if (hasSub && isExpanded) {
          renderSubtree(folder.id, depth + 1);
        }
      }
    };

    renderSubtree(null, 1);
  }

  function createInlineRenameInput(item: HandoutItem): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'vtt-input';
    input.value = item.name;
    input.style.padding = '2px 6px';
    input.style.fontSize = '12px';
    input.style.width = '100%';
    input.style.minWidth = '0';
    let finished = false;
    const cancel = () => {
      if (finished) return;
      finished = true;
      renamingItemId = null;
      renderExplorer();
    };
    const commit = async () => {
      if (finished) return;
      finished = true;
      const next = input.value.trim();
      renamingItemId = null;
      if (!next || next === item.name) {
        renderExplorer();
        return;
      }
      try {
        await api.updateHandout(item.id, { name: next });
        setStatus(`Renamed to "${next}"`);
        await refresh();
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : 'Failed to rename entry',
          true
        );
        renderExplorer();
      }
    };
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        void commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    });
    input.addEventListener('blur', () => {
      void commit();
    });
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return input;
  }

  function buildItemActionButtons(
    item: HandoutItem,
    isGm: boolean
  ): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'handouts-item-actions';

    if (item.nodeType === 'file') {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'mini-btn mini-btn-xs';
      openBtn.textContent = 'Open';
      openBtn.title = 'Open in floating viewer window';
      openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void launchHandout(item);
      });
      actions.appendChild(openBtn);
    } else {
      const enterBtn = document.createElement('button');
      enterBtn.type = 'button';
      enterBtn.className = 'mini-btn mini-btn-xs';
      enterBtn.textContent = 'Open';
      enterBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        currentFolderId = item.id;
        expandedFolders.add(item.id);
        renderExplorer();
      });
      actions.appendChild(enterBtn);
    }

    if (isGm) {
      // Cross-category actions for images & videos
      if (
        item.nodeType === 'file' &&
        (item.fileKind === 'image' || item.fileKind === 'video') &&
        callbacks?.onUseAsMap
      ) {
        const mapBtn = document.createElement('button');
        mapBtn.type = 'button';
        mapBtn.className = 'mini-btn mini-btn-xs';
        mapBtn.textContent = '🗺';
        mapBtn.title = 'Use this asset as a Battlemap (creates/loads Scene)';
        mapBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void callbacks.onUseAsMap?.(item);
        });
        actions.appendChild(mapBtn);
      }

      if (
        item.nodeType === 'file' &&
        item.fileKind === 'image' &&
        callbacks?.onSetTokenAvatar
      ) {
        const avBtn = document.createElement('button');
        avBtn.type = 'button';
        avBtn.className = 'mini-btn mini-btn-xs';
        avBtn.textContent = '👤';
        avBtn.title = 'Apply this image as Avatar for the selected Token';
        avBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void callbacks.onSetTokenAvatar?.(item);
        });
        actions.appendChild(avBtn);
      }

      // Hide / Reveal Toggle (Revealing a file automatically pops open window on players' screens!)
      const visBtn = document.createElement('button');
      visBtn.type = 'button';
      visBtn.className = `mini-btn mini-btn-xs handouts-vis-btn ${
        item.visibleToPlayers ? 'active' : ''
      }`;
      visBtn.textContent = item.visibleToPlayers ? '👁 Reveal' : '🚫 Hidden';
      visBtn.title = item.visibleToPlayers
        ? 'Revealed to Players (click to Hide and close on players screens)'
        : 'Hidden from Players (click to Reveal and auto-launch on players screens)';
      visBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void toggleItemVisibility(item);
      });
      actions.appendChild(visBtn);

      // Re-pop / Show Players button if already visible
      if (item.nodeType === 'file' && item.visibleToPlayers) {
        const pushBtn = document.createElement('button');
        pushBtn.type = 'button';
        pushBtn.className = 'mini-btn mini-btn-xs';
        pushBtn.textContent = '📢';
        pushBtn.title =
          'Pop open this entry on all connected players screens again';
        pushBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void launchHandout(item, { broadcastToPlayers: true });
        });
        actions.appendChild(pushBtn);
      }

      // Quick Inline Rename button
      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = `mini-btn mini-btn-xs ${
        renamingItemId === item.id ? 'active' : ''
      }`;
      renameBtn.textContent = 'Rename';
      renameBtn.title = 'Rename this entry inline';
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        renamingItemId = renamingItemId === item.id ? null : item.id;
        renderExplorer();
      });
      actions.appendChild(renameBtn);

      // Full Edit Drawer button
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = `mini-btn mini-btn-xs ${
        editingItemId === item.id ? 'active' : ''
      }`;
      editBtn.textContent = '✎';
      editBtn.title = 'Edit name, folder, tags, URL, or replace file';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (editingItemId === item.id) {
          closeAllDrawers();
        } else {
          openEditDrawerForItem(item);
        }
      });
      actions.appendChild(editBtn);

      // Delete
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.style.padding = '0 7px';
      delBtn.style.height = '22px';
      delBtn.textContent = '✕';
      delBtn.title =
        item.nodeType === 'folder'
          ? 'Delete folder and all contents'
          : 'Delete asset from Journal';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const { deletedIds } = await api.deleteHandout(item.id);
          for (const did of deletedIds) {
            closeLaunchedHandout(did);
            selectedIds.delete(did);
          }
          await refresh();
        } catch (err) {
          setStatus(
            err instanceof Error ? err.message : 'Failed to delete entry',
            true
          );
        }
      });
      actions.appendChild(delBtn);
    }

    return actions;
  }

  function renderFolderContents(): void {
    listPane.textContent = '';
    const isGm = isGmUser();
    const byId = new Map(items.map((i) => [i.id, i]));

    // Prune stale selectedIds
    for (const sid of Array.from(selectedIds)) {
      if (!byId.has(sid)) selectedIds.delete(sid);
    }

    // Ensure currentFolderId still exists
    if (currentFolderId !== null && !byId.has(currentFolderId)) {
      currentFolderId = null;
    }

    // Parent folder ".." navigation row when inside a subfolder
    if (
      currentFolderId !== null &&
      !searchQuery &&
      categoryFilter === 'all'
    ) {
      const curFolder = byId.get(currentFolderId);
      const upRow = document.createElement('div');
      upRow.className = 'handouts-item-row handouts-up-row';
      const upIcon = document.createElement('span');
      upIcon.className = 'handouts-item-icon';
      upIcon.textContent = '⬆';
      const upName = document.createElement('span');
      upName.className = 'handouts-item-name';
      const parentLabel = curFolder?.parentId
        ? byId.get(curFolder.parentId)?.name ?? 'Root'
        : 'Root';
      upName.textContent = `.. (Up to ${parentLabel})`;
      upRow.append(upIcon, upName);
      upRow.addEventListener('click', () => {
        currentFolderId = curFolder?.parentId ?? null;
        renderExplorer();
      });
      bindFolderDropTarget(upRow, curFolder?.parentId ?? null);
      listPane.appendChild(upRow);
    }

    const visibleItems = items.filter((i) => {
      if (searchQuery) {
        const hay =
          `${i.name} ${i.fileKind} ${i.tags ?? ''}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
        if (categoryFilter !== 'all') {
          return matchesCategoryFilter(i, categoryFilter, byId);
        }
        return true;
      }
      if (categoryFilter !== 'all') {
        return matchesCategoryFilter(i, categoryFilter, byId);
      }
      return i.parentId === currentFolderId;
    });

    renderBulkBar(visibleItems);

    if (visibleItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'handouts-empty';
      empty.textContent = searchQuery
        ? 'No journal entries or assets match your search.'
        : categoryFilter !== 'all'
        ? 'No saved assets in this category yet. Click Upload Assets or Load URL above.'
        : isGm
        ? 'Folder is empty. Upload files, load a URL / Google Doc, create a note, or drag files here.'
        : 'No journal entries revealed in this folder yet.';
      listPane.appendChild(empty);
      return;
    }

    if (viewMode === 'grid') {
      const gridContainer = document.createElement('div');
      gridContainer.className = 'journal-grid-container';

      for (const item of visibleItems) {
        const meta = KIND_META[item.fileKind] ?? KIND_META.text;
        const card = document.createElement('div');
        card.className = `journal-grid-card ${
          item.nodeType === 'folder' ? 'is-folder' : 'is-file'
        } ${selectedIds.has(item.id) ? 'selected' : ''}`;

        attachHandoutDragSource(card, item);
        if (item.nodeType === 'folder') {
          bindFolderDropTarget(card, item.id);
        }

        // Thumbnail / Media Stage
        const thumbBox = document.createElement('div');
        thumbBox.className = 'journal-grid-thumb';
        const mediaSrc = item.fileUrl || item.externalUrl || '';

        if (item.fileKind === 'image' && mediaSrc) {
          const img = document.createElement('img');
          img.src = mediaSrc;
          img.alt = item.name;
          img.loading = 'lazy';
          img.draggable = false;
          if (
            categoryFilter === 'avatars' ||
            Boolean(item.linkedAvatarFile) ||
            hasTag(item, 'avatar')
          ) {
            img.classList.add('is-avatar-thumb');
          }
          thumbBox.appendChild(img);
        } else if (item.fileKind === 'video' && mediaSrc) {
          const vid = document.createElement('video');
          vid.src = mediaSrc;
          vid.muted = true;
          vid.loop = true;
          vid.playsInline = true;
          vid.preload = 'metadata';
          card.addEventListener('pointerenter', () => {
            void vid.play().catch(() => {});
          });
          card.addEventListener('pointerleave', () => {
            vid.pause();
          });
          thumbBox.appendChild(vid);
        } else if (item.fileKind === 'audio' && mediaSrc) {
          const playBtn = document.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'mini-btn';
          const isPlaying =
            previewAudioEl &&
            !previewAudioEl.paused &&
            previewAudioItemId === item.id;
          playBtn.textContent = isPlaying ? '⏸ Pause' : '▶ Play Audio';
          playBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (
              previewAudioEl &&
              previewAudioItemId === item.id &&
              !previewAudioEl.paused
            ) {
              previewAudioEl.pause();
              previewAudioItemId = null;
              renderFolderContents();
              return;
            }
            if (previewAudioEl) {
              previewAudioEl.pause();
            }
            previewAudioEl = new Audio(mediaSrc);
            previewAudioItemId = item.id;
            previewAudioEl.onended = () => {
              previewAudioItemId = null;
              renderFolderContents();
            };
            void previewAudioEl.play().catch(() => {});
            renderFolderContents();
          });
          thumbBox.appendChild(playBtn);
        } else {
          const bigIcon = document.createElement('span');
          bigIcon.className = 'journal-grid-icon';
          bigIcon.textContent = meta.icon;
          thumbBox.appendChild(bigIcon);
        }

        if (isGm) {
          const selCheck = document.createElement('input');
          selCheck.type = 'checkbox';
          selCheck.className = 'journal-card-check';
          selCheck.checked = selectedIds.has(item.id);
          selCheck.title = 'Select for bulk organize / delete';
          selCheck.addEventListener('click', (e) => e.stopPropagation());
          selCheck.addEventListener('change', () => {
            if (selCheck.checked) selectedIds.add(item.id);
            else selectedIds.delete(item.id);
            card.classList.toggle('selected', selCheck.checked);
            renderBulkBar(visibleItems);
          });
          thumbBox.appendChild(selCheck);
        }

        const badgeEl = document.createElement('span');
        badgeEl.className = 'handouts-kind-badge journal-card-badge';
        badgeEl.style.borderColor = `${meta.color}66`;
        badgeEl.style.color = meta.color;
        badgeEl.textContent = meta.badge;
        thumbBox.appendChild(badgeEl);

        thumbBox.addEventListener('click', () => {
          if (item.nodeType === 'folder') {
            currentFolderId = item.id;
            expandedFolders.add(item.id);
            categoryFilter = 'all';
            for (const [k, b] of filterBtns) {
              b.classList.toggle('active', k === 'all');
            }
            renderExplorer();
          } else {
            void launchHandout(item);
          }
        });

        const infoRow = document.createElement('div');
        infoRow.className = 'journal-grid-info';
        if (isGm && renamingItemId === item.id) {
          infoRow.appendChild(createInlineRenameInput(item));
        } else {
          const titleEl = document.createElement('div');
          titleEl.className = 'handouts-item-name u-truncate';
          titleEl.textContent = item.name;
          titleEl.title = isGm ? `${item.name} (click to rename)` : item.name;
          if (isGm) {
            titleEl.style.cursor = 'text';
            titleEl.addEventListener('click', (e) => {
              e.stopPropagation();
              renamingItemId = item.id;
              renderExplorer();
            });
          }
          infoRow.appendChild(titleEl);
        }

        const subParts: string[] = [];
        if (item.parentId !== null && (searchQuery || categoryFilter !== 'all')) {
          const pName = byId.get(item.parentId)?.name;
          if (pName) subParts.push(`📁 ${pName}`);
        }
        if (item.sizeBytes > 0) subParts.push(formatBytes(item.sizeBytes));
        if (item.tags) subParts.push(`#${item.tags}`);
        if (subParts.length > 0) {
          const subEl = document.createElement('div');
          subEl.className = 'handouts-item-sub u-truncate';
          subEl.textContent = subParts.join(' · ');
          infoRow.appendChild(subEl);
        }

        const actions = buildItemActionButtons(item, isGm);
        card.append(thumbBox, infoRow, actions);
        gridContainer.appendChild(card);
      }

      listPane.appendChild(gridContainer);
      return;
    }

    // List View
    for (const item of visibleItems) {
      const meta = KIND_META[item.fileKind] ?? KIND_META.text;
      const row = document.createElement('div');
      row.className = `handouts-item-row ${
        item.nodeType === 'folder' ? 'is-folder' : 'is-file'
      }`;
      row.title =
        item.nodeType === 'folder'
          ? 'Click to open folder • Drag onto another folder to move'
          : 'Double-click or click Open to view • Drag onto battlemap to launch in floating window';

      attachHandoutDragSource(row, item);
      if (item.nodeType === 'folder') {
        bindFolderDropTarget(row, item.id);
      }

      const left = document.createElement('div');
      left.className = 'handouts-item-main';

      if (isGm) {
        const selCheck = document.createElement('input');
        selCheck.type = 'checkbox';
        selCheck.checked = selectedIds.has(item.id);
        selCheck.title = 'Select for bulk actions';
        selCheck.addEventListener('click', (e) => e.stopPropagation());
        selCheck.addEventListener('change', () => {
          if (selCheck.checked) selectedIds.add(item.id);
          else selectedIds.delete(item.id);
          renderBulkBar(visibleItems);
        });
        left.appendChild(selCheck);
      }

      const mediaSrc = item.fileUrl || item.externalUrl || '';
      if (item.fileKind === 'image' && mediaSrc) {
        const miniThumb = document.createElement('img');
        miniThumb.src = mediaSrc;
        miniThumb.alt = '';
        miniThumb.loading = 'lazy';
        miniThumb.className = 'journal-list-thumb';
        left.appendChild(miniThumb);
      } else {
        const iconEl = document.createElement('span');
        iconEl.className = 'handouts-item-icon';
        iconEl.textContent = meta.icon;
        left.appendChild(iconEl);
      }

      const badgeEl = document.createElement('span');
      badgeEl.className = 'handouts-kind-badge';
      badgeEl.style.borderColor = `${meta.color}66`;
      badgeEl.style.color = meta.color;
      badgeEl.textContent = meta.badge;

      const nameWrap = document.createElement('div');
      nameWrap.className = 'handouts-item-title-col';

      if (isGm && renamingItemId === item.id) {
        nameWrap.appendChild(createInlineRenameInput(item));
      } else {
        const nameEl = document.createElement('span');
        nameEl.className = 'handouts-item-name u-truncate';
        nameEl.textContent = item.name;
        if (isGm && item.nodeType === 'file') {
          nameEl.title = `${item.name} (click to rename)`;
          nameEl.style.cursor = 'text';
          nameEl.addEventListener('click', (e) => {
            e.stopPropagation();
            renamingItemId = item.id;
            renderExplorer();
          });
        }
        nameWrap.appendChild(nameEl);
      }

      const subParts: string[] = [];
      if (
        (searchQuery || categoryFilter !== 'all') &&
        item.parentId !== null
      ) {
        const pName = byId.get(item.parentId)?.name;
        if (pName) subParts.push(`📁 ${pName}`);
      }
      if (item.nodeType === 'folder') {
        const childCount = items.filter((c) => c.parentId === item.id).length;
        subParts.push(`${childCount} item${childCount === 1 ? '' : 's'}`);
      } else if (item.sizeBytes > 0) {
        subParts.push(formatBytes(item.sizeBytes));
      } else if (item.externalUrl) {
        subParts.push('Linked URL');
      }
      if (item.tags) {
        subParts.push(`#${item.tags}`);
      }

      if (subParts.length > 0) {
        const subEl = document.createElement('span');
        subEl.className = 'handouts-item-sub';
        subEl.textContent = subParts.join(' · ');
        nameWrap.appendChild(subEl);
      }

      left.append(badgeEl, nameWrap);

      left.addEventListener('click', () => {
        if (item.nodeType === 'folder') {
          currentFolderId = item.id;
          expandedFolders.add(item.id);
          searchQuery = '';
          searchInput.value = '';
          categoryFilter = 'all';
          for (const [k, b] of filterBtns) {
            b.classList.toggle('active', k === 'all');
          }
          renderExplorer();
        }
      });
      row.addEventListener('dblclick', () => {
        if (item.nodeType === 'folder') {
          currentFolderId = item.id;
          expandedFolders.add(item.id);
          searchQuery = '';
          searchInput.value = '';
          categoryFilter = 'all';
          for (const [k, b] of filterBtns) {
            b.classList.toggle('active', k === 'all');
          }
          renderExplorer();
        } else {
          void launchHandout(item);
        }
      });

      const actions = buildItemActionButtons(item, isGm);
      row.append(left, actions);
      listPane.appendChild(row);
    }
  }

  function renderExplorer(): void {
    const isGm = isGmUser();
    gmToolbar.style.display = isGm ? 'flex' : 'none';
    const revealedFilterBtn = filterBtns.get('revealed');
    if (revealedFilterBtn) {
      revealedFilterBtn.style.display = isGm ? '' : 'none';
    }
    if (!isGm) {
      closeAllDrawers();
      selectedIds.clear();
    }
    renderBreadcrumbs();
    renderFolderTree();
    renderFolderContents();
  }

  // --- Floating, Resizable, Rotatable Media Viewer Window ---
  function getDefaultViewerDimensions(kind: HandoutFileKind): {
    w: number;
    h: number;
  } {
    switch (kind) {
      case 'image':
        return { w: 540, h: 460 };
      case 'video':
        return { w: 580, h: 400 };
      case 'audio':
        return { w: 380, h: 190 };
      case 'gdoc':
      case 'gsheet':
      case 'gslide':
      case 'pdf':
      case 'url':
        return { w: 680, h: 540 };
      case 'log':
        return { w: 620, h: 420 };
      case 'text':
      default:
        return { w: 480, h: 400 };
    }
  }

  function buildViewerBody(
    viewerWin: FloatingWindowInstance,
    initialItem: HandoutItem
  ): (updated: HandoutItem) => void {
    let currentItem = initialItem;

    const renderContent = () => {
      const isGm = isGmUser();
      const meta = KIND_META[currentItem.fileKind] ?? KIND_META.text;
      const titleEl = viewerWin.win.querySelector(
        '.floating-win-title'
      ) as HTMLElement | null;
      if (titleEl) {
        titleEl.textContent = `⠿ ${meta.icon} ${currentItem.name}`;
      }

      viewerWin.body.textContent = '';

      const container = document.createElement('div');
      container.className = 'handout-viewer-container';

      // Top Control Subbar inside viewer
      const subBar = document.createElement('div');
      subBar.className = 'handout-viewer-bar';

      const leftInfo = document.createElement('div');
      leftInfo.className = 'panel-row';
      leftInfo.style.gap = '6px';

      const kindBadge = document.createElement('span');
      kindBadge.className = 'handouts-kind-badge';
      kindBadge.style.borderColor = `${meta.color}66`;
      kindBadge.style.color = meta.color;
      kindBadge.textContent = meta.badge;
      leftInfo.appendChild(kindBadge);

      if (isGm) {
        const renameIn = document.createElement('input');
        renameIn.type = 'text';
        renameIn.className = 'vtt-input';
        renameIn.value = currentItem.name;
        renameIn.title = 'Rename asset';
        renameIn.style.width = '160px';
        renameIn.style.padding = '2px 6px';
        renameIn.style.fontSize = '12px';
        const commitViewerRename = async () => {
          const next = renameIn.value.trim();
          if (!next) {
            renameIn.value = currentItem.name;
            return;
          }
          if (next === currentItem.name) return;
          try {
            const { handout } = await api.updateHandout(currentItem.id, {
              name: next,
            });
            currentItem = handout;
            const winTitle = viewerWin.win.querySelector('.floating-win-title');
            if (winTitle) winTitle.textContent = `⠿ ${currentItem.name}`;
            await refresh();
          } catch {
            renameIn.value = currentItem.name;
          }
        };
        renameIn.addEventListener('change', () => void commitViewerRename());
        renameIn.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            void commitViewerRename();
            renameIn.blur();
          } else if (e.key === 'Escape') {
            renameIn.value = currentItem.name;
            renameIn.blur();
          }
        });
        leftInfo.appendChild(renameIn);
      }

      if (currentItem.sizeBytes > 0) {
        const sz = document.createElement('span');
        sz.className = 'vtt-status-text';
        sz.textContent = formatBytes(currentItem.sizeBytes);
        leftInfo.appendChild(sz);
      }

      const rightControls = document.createElement('div');
      rightControls.className = 'panel-row';
      rightControls.style.gap = '4px';

      const srcUrl = currentItem.fileUrl || currentItem.externalUrl;
      if (srcUrl) {
        const extLink = document.createElement('a');
        extLink.href = currentItem.externalUrl || srcUrl;
        extLink.target = '_blank';
        extLink.rel = 'noopener noreferrer';
        extLink.className = 'mini-btn mini-btn-xs';
        extLink.style.textDecoration = 'none';
        extLink.textContent = 'Open ↗';
        extLink.title = 'Open original file or link in a new browser tab';
        rightControls.appendChild(extLink);
      }

      if (isGm) {
        const visBtn = document.createElement('button');
        visBtn.type = 'button';
        visBtn.className = `mini-btn mini-btn-xs ${
          currentItem.visibleToPlayers ? 'active' : ''
        }`;
        visBtn.textContent = currentItem.visibleToPlayers
          ? '👁 Revealed'
          : '🚫 Hidden';
        visBtn.title = currentItem.visibleToPlayers
          ? 'Revealed to players (click to Hide and close on players screens)'
          : 'Hidden from players (click to Reveal and launch on players screens)';
        visBtn.addEventListener('click', async () => {
          const nextVis = !currentItem.visibleToPlayers;
          const { handout } = await api.updateHandout(currentItem.id, {
            visibleToPlayers: nextVis,
          });
          currentItem = handout;
          renderContent();
          await refresh();
          if (nextVis) {
            sendSyncAction({
              action: 'handout:launch',
              handoutId: currentItem.id,
              x: viewerWin.state.x,
              y: viewerWin.state.y,
            });
          } else {
            sendSyncAction({
              action: 'handout:close',
              handoutId: currentItem.id,
            });
          }
        });

        const pushBtn = document.createElement('button');
        pushBtn.type = 'button';
        pushBtn.className = 'mini-btn mini-btn-xs';
        pushBtn.textContent = '📢 Show Players';
        pushBtn.title = 'Reveal and pop open this window on all players screens';
        pushBtn.addEventListener('click', async () => {
          if (!currentItem.visibleToPlayers) {
            const { handout } = await api.updateHandout(currentItem.id, {
              visibleToPlayers: true,
            });
            currentItem = handout;
            renderContent();
            await refresh();
          }
          sendSyncAction({
            action: 'handout:launch',
            handoutId: currentItem.id,
            x: viewerWin.state.x,
            y: viewerWin.state.y,
          });
        });

        const closeAllBtn = document.createElement('button');
        closeAllBtn.type = 'button';
        closeAllBtn.className = 'mini-btn mini-btn-xs';
        closeAllBtn.textContent = '✕ Close Players';
        closeAllBtn.title = 'Close this window on all players screens';
        closeAllBtn.addEventListener('click', () => {
          sendSyncAction({
            action: 'handout:close',
            handoutId: currentItem.id,
          });
        });

        rightControls.append(visBtn, pushBtn, closeAllBtn);
      }

      subBar.append(leftInfo, rightControls);
      container.appendChild(subBar);

      // Main Media Stage
      const stage = document.createElement('div');
      stage.className = `handout-viewer-stage kind-${currentItem.fileKind}`;

      if (currentItem.fileKind === 'image') {
        const mediaSrc = currentItem.fileUrl || currentItem.externalUrl || '';
        let zoom = 1;
        let panX = 0;
        let panY = 0;

        const imgToolbar = document.createElement('div');
        imgToolbar.className = 'handout-media-subbar';

        const zoomOutBtn = document.createElement('button');
        zoomOutBtn.type = 'button';
        zoomOutBtn.className = 'mini-btn mini-btn-xs';
        zoomOutBtn.textContent = '−';

        const zoomResetBtn = document.createElement('button');
        zoomResetBtn.type = 'button';
        zoomResetBtn.className = 'mini-btn mini-btn-xs';
        zoomResetBtn.textContent = 'Fit';

        const zoomInBtn = document.createElement('button');
        zoomInBtn.type = 'button';
        zoomInBtn.className = 'mini-btn mini-btn-xs';
        zoomInBtn.textContent = '+';

        imgToolbar.append(zoomOutBtn, zoomResetBtn, zoomInBtn);
        leftInfo.appendChild(imgToolbar);

        const viewport = document.createElement('div');
        viewport.className = 'handout-image-viewport';

        const img = document.createElement('img');
        img.src = mediaSrc;
        img.alt = currentItem.name;
        img.className = 'handout-image-el';
        img.draggable = false;

        const applyTransform = () => {
          img.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
          zoomResetBtn.textContent =
            zoom === 1 && panX === 0 && panY === 0
              ? 'Fit'
              : `${Math.round(zoom * 100)}%`;
        };

        zoomInBtn.addEventListener('click', () => {
          zoom = Math.min(8, zoom * 1.25);
          applyTransform();
        });
        zoomOutBtn.addEventListener('click', () => {
          zoom = Math.max(0.25, zoom / 1.25);
          applyTransform();
        });
        zoomResetBtn.addEventListener('click', () => {
          zoom = 1;
          panX = 0;
          panY = 0;
          applyTransform();
        });

        viewport.addEventListener(
          'wheel',
          (e) => {
            e.preventDefault();
            e.stopPropagation();
            const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
            zoom = Math.min(8, Math.max(0.25, zoom * factor));
            applyTransform();
          },
          { passive: false }
        );

        let draggingImg = false;
        let lastX = 0;
        let lastY = 0;
        viewport.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          draggingImg = true;
          lastX = e.clientX;
          lastY = e.clientY;
          viewport.setPointerCapture(e.pointerId);
        });
        viewport.addEventListener('pointermove', (e) => {
          if (!draggingImg) return;
          panX += e.clientX - lastX;
          panY += e.clientY - lastY;
          lastX = e.clientX;
          lastY = e.clientY;
          applyTransform();
        });
        const stopImgDrag = () => {
          draggingImg = false;
        };
        viewport.addEventListener('pointerup', stopImgDrag);
        viewport.addEventListener('pointercancel', stopImgDrag);

        viewport.appendChild(img);
        stage.appendChild(viewport);
      } else if (currentItem.fileKind === 'video') {
        const mediaSrc = currentItem.fileUrl || currentItem.externalUrl || '';
        const vid = document.createElement('video');
        vid.src = mediaSrc;
        vid.controls = true;
        vid.autoplay = true;
        vid.playsInline = true;
        vid.className = 'handout-video-el';

        const loopBtn = document.createElement('button');
        loopBtn.type = 'button';
        loopBtn.className = 'mini-btn mini-btn-xs';
        loopBtn.textContent = 'Loop: Off';
        loopBtn.addEventListener('click', () => {
          vid.loop = !vid.loop;
          loopBtn.textContent = vid.loop ? 'Loop: On' : 'Loop: Off';
          loopBtn.classList.toggle('active', vid.loop);
        });
        leftInfo.appendChild(loopBtn);

        stage.appendChild(vid);
      } else if (currentItem.fileKind === 'audio') {
        const mediaSrc = currentItem.fileUrl || currentItem.externalUrl || '';
        const audioWrap = document.createElement('div');
        audioWrap.className = 'handout-audio-deck';

        const titleRow = document.createElement('div');
        titleRow.className = 'handout-audio-title';
        titleRow.textContent = `🎵 ${currentItem.name}`;

        const aud = document.createElement('audio');
        aud.src = mediaSrc;
        aud.controls = true;
        aud.autoplay = true;
        aud.className = 'handout-audio-el';

        const loopBtn = document.createElement('button');
        loopBtn.type = 'button';
        loopBtn.className = 'mini-btn mini-btn-xs';
        loopBtn.textContent = 'Loop: Off';
        loopBtn.addEventListener('click', () => {
          aud.loop = !aud.loop;
          loopBtn.textContent = aud.loop ? 'Loop: On' : 'Loop: Off';
          loopBtn.classList.toggle('active', aud.loop);
        });
        leftInfo.appendChild(loopBtn);

        audioWrap.append(titleRow, aud);
        stage.appendChild(audioWrap);
      } else if (
        currentItem.fileKind === 'gdoc' ||
        currentItem.fileKind === 'gsheet' ||
        currentItem.fileKind === 'gslide' ||
        currentItem.fileKind === 'pdf' ||
        currentItem.fileKind === 'url'
      ) {
        const rawSrc = currentItem.fileUrl || currentItem.externalUrl || '';
        const isLocalUpload = Boolean(currentItem.fileUrl);
        const embedSrc = isLocalUpload
          ? isSafeHandoutUrl(currentItem.fileUrl!)
            ? currentItem.fileUrl!
            : 'about:blank'
          : toEmbeddableUrl(rawSrc);

        const iframe = document.createElement('iframe');
        iframe.src = embedSrc;
        iframe.className = 'handout-iframe-el';
        iframe.setAttribute(
          'sandbox',
          isLocalUpload
            ? 'allow-scripts allow-forms allow-popups'
            : 'allow-scripts allow-same-origin allow-forms allow-popups allow-presentation'
        );
        iframe.setAttribute(
          'allow',
          'autoplay; fullscreen; encrypted-media'
        );
        stage.appendChild(iframe);
      } else if (currentItem.fileKind === 'log') {
        const logText = currentItem.textContent ?? '';
        let filterTerm = '';
        let wrapLines = true;
        let editing = false;

        const filterIn = document.createElement('input');
        filterIn.type = 'search';
        filterIn.className = 'vtt-input';
        filterIn.style.width = '140px';
        filterIn.style.padding = '2px 6px';
        filterIn.style.fontSize = '11px';
        filterIn.placeholder = 'Filter log lines...';

        const wrapBtn = document.createElement('button');
        wrapBtn.type = 'button';
        wrapBtn.className = 'mini-btn mini-btn-xs active';
        wrapBtn.textContent = 'Wrap';

        leftInfo.append(filterIn, wrapBtn);

        const logBox = document.createElement('div');
        logBox.className = 'handout-log-viewer';

        const renderLogLines = () => {
          logBox.textContent = '';
          const lines = logText.replace(/\r\n/g, '\n').split('\n');
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (filterTerm && !line.toLowerCase().includes(filterTerm)) {
              continue;
            }
            const row = document.createElement('div');
            row.className = `handout-log-line ${wrapLines ? 'wrap' : 'nowrap'}`;
            if (/error|exception|fail|critical|fatal/i.test(line)) {
              row.classList.add('log-error');
            } else if (/warn|caution/i.test(line)) {
              row.classList.add('log-warn');
            }

            const num = document.createElement('span');
            num.className = 'handout-log-num';
            num.textContent = String(i + 1);

            const txt = document.createElement('span');
            txt.className = 'handout-log-text';
            txt.textContent = line || ' ';

            row.append(num, txt);
            logBox.appendChild(row);
          }
        };

        filterIn.addEventListener('input', () => {
          filterTerm = filterIn.value.trim().toLowerCase();
          renderLogLines();
        });

        wrapBtn.addEventListener('click', () => {
          wrapLines = !wrapLines;
          wrapBtn.classList.toggle('active', wrapLines);
          renderLogLines();
        });

        if (isGm) {
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'mini-btn mini-btn-xs';
          editBtn.textContent = '✎ Edit';
          const editorArea = document.createElement('textarea');
          editorArea.className = 'handout-text-editor is-monospace';
          editorArea.value = logText;
          editorArea.style.display = 'none';

          editBtn.addEventListener('click', async () => {
            if (!editing) {
              editing = true;
              editBtn.textContent = '💾 Save';
              editBtn.classList.add('active');
              logBox.style.display = 'none';
              editorArea.style.display = 'block';
              editorArea.focus();
            } else {
              const { handout } = await api.updateHandout(currentItem.id, {
                textContent: editorArea.value,
              });
              currentItem = handout;
              editing = false;
              renderContent();
              await refresh();
            }
          });
          leftInfo.appendChild(editBtn);
          stage.appendChild(editorArea);
        }

        renderLogLines();
        stage.appendChild(logBox);
      } else {
        // 'text' (.txt, .md, .csv, .json, notes)
        const textBody = currentItem.textContent ?? '';
        const isCsv =
          currentItem.mime === 'text/csv' ||
          currentItem.name.toLowerCase().endsWith('.csv');
        let showTable = isCsv;
        let editing = false;

        const textView = document.createElement('div');
        textView.className = 'handout-text-viewer';

        const renderTextView = () => {
          textView.textContent = '';
          if (showTable) {
            const rows = parseCsvRows(textBody);
            if (rows.length > 0) {
              const table = document.createElement('table');
              table.className = 'handout-csv-table';
              const thead = document.createElement('thead');
              const htr = document.createElement('tr');
              for (const cell of rows[0]) {
                const th = document.createElement('th');
                th.textContent = cell;
                htr.appendChild(th);
              }
              thead.appendChild(htr);
              table.appendChild(thead);

              const tbody = document.createElement('tbody');
              for (let r = 1; r < rows.length; r++) {
                const tr = document.createElement('tr');
                for (const cell of rows[r]) {
                  const td = document.createElement('td');
                  td.textContent = cell;
                  tr.appendChild(td);
                }
                tbody.appendChild(tr);
              }
              table.appendChild(tbody);
              textView.appendChild(table);
              return;
            }
          }
          const pre = document.createElement('pre');
          pre.className = 'handout-text-pre';
          pre.textContent = textBody || '(Empty file)';
          textView.appendChild(pre);
        };

        if (isCsv) {
          const toggleCsvBtn = document.createElement('button');
          toggleCsvBtn.type = 'button';
          toggleCsvBtn.className = 'mini-btn mini-btn-xs active';
          toggleCsvBtn.textContent = 'Table';
          toggleCsvBtn.addEventListener('click', () => {
            showTable = !showTable;
            toggleCsvBtn.textContent = showTable ? 'Table' : 'Raw';
            toggleCsvBtn.classList.toggle('active', showTable);
            renderTextView();
          });
          leftInfo.appendChild(toggleCsvBtn);
        }

        if (isGm) {
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'mini-btn mini-btn-xs';
          editBtn.textContent = '✎ Edit';

          const editorArea = document.createElement('textarea');
          editorArea.className = 'handout-text-editor';
          editorArea.value = textBody;
          editorArea.style.display = 'none';

          editBtn.addEventListener('click', async () => {
            if (!editing) {
              editing = true;
              editBtn.textContent = '💾 Save';
              editBtn.classList.add('active');
              textView.style.display = 'none';
              editorArea.style.display = 'block';
              editorArea.focus();
            } else {
              const { handout } = await api.updateHandout(currentItem.id, {
                textContent: editorArea.value,
              });
              currentItem = handout;
              editing = false;
              renderContent();
              await refresh();
            }
          });
          leftInfo.appendChild(editBtn);
          stage.appendChild(editorArea);
        }

        renderTextView();
        stage.appendChild(textView);
      }

      container.appendChild(stage);
      viewerWin.body.appendChild(container);
    };

    renderContent();

    return (updated: HandoutItem) => {
      currentItem = updated;
      renderContent();
    };
  }

  async function launchHandout(
    itemOrId: HandoutItem | number,
    options?: {
      x?: number;
      y?: number;
      broadcastToPlayers?: boolean;
      fromBattlemapDrop?: boolean;
    }
  ): Promise<void> {
    let target: HandoutItem | undefined =
      typeof itemOrId === 'number'
        ? items.find((i) => i.id === itemOrId)
        : itemOrId;

    if (!target) {
      await refresh();
      target =
        typeof itemOrId === 'number'
          ? items.find((i) => i.id === itemOrId)
          : items.find((i) => i.id === itemOrId.id);
    }
    if (!target) return;

    // If a folder is dropped onto the battlemap, open the Journal Explorer to that folder
    if (target.nodeType === 'folder') {
      currentFolderId = target.id;
      expandedFolders.add(target.id);
      win.setOpen(true);
      renderExplorer();
      return;
    }

    const shouldShare =
      isGmUser() &&
      (Boolean(options?.broadcastToPlayers) ||
        (Boolean(options?.fromBattlemapDrop) && autoShareOnDrop));

    if (shouldShare && !target.visibleToPlayers) {
      try {
        const { handout } = await api.updateHandout(target.id, {
          visibleToPlayers: true,
        });
        target = handout;
        await refresh();
      } catch {
        // continue launching locally
      }
    }

    const dims = getDefaultViewerDimensions(target.fileKind);
    const defaultX = Math.max(
      16,
      Math.min(
        window.innerWidth - dims.w - 16,
        options?.x !== undefined
          ? Math.round(options.x - dims.w / 2)
          : Math.round(window.innerWidth / 2 - dims.w / 2)
      )
    );
    const defaultY = Math.max(
      16,
      Math.min(
        window.innerHeight - dims.h - 16,
        options?.y !== undefined
          ? Math.round(options.y - 24)
          : Math.round(window.innerHeight / 2 - dims.h / 2)
      )
    );

    const existing = launchedViewers.get(target.id);
    if (existing) {
      if (options?.x !== undefined && options?.y !== undefined) {
        existing.win.state.x = defaultX;
        existing.win.state.y = defaultY;
      }
      existing.win.state.collapsed = false;
      existing.win.render();
      existing.win.setOpen(true);
      existing.updateItem(target);
    } else {
      const meta = KIND_META[target.fileKind] ?? KIND_META.text;
      const viewerWin = createFloatingWindow({
        title: `${meta.icon} ${target.name}`,
        x: defaultX,
        y: defaultY,
        w: dims.w,
        h: dims.h,
        rotatable: true,
        collapsible: true,
        closable: true,
        defaultCollapsed: false,
        resizable: true,
        onClose: () => {
          viewerWin.body
            .querySelectorAll<HTMLMediaElement>('video, audio')
            .forEach((m) => m.pause());
          viewerWin.body
            .querySelectorAll<HTMLIFrameElement>('iframe')
            .forEach((f) => {
              f.src = 'about:blank';
            });
          launchedViewers.delete(target!.id);
          viewerWin.win.remove();
        },
      });
      viewerWin.win.classList.add('handout-viewer-win');

      if (options?.x !== undefined && options?.y !== undefined) {
        viewerWin.state.x = defaultX;
        viewerWin.state.y = defaultY;
        viewerWin.render();
      }

      const updateItem = buildViewerBody(viewerWin, target);
      launchedViewers.set(target.id, {
        handoutId: target.id,
        win: viewerWin,
        updateItem,
      });
      viewerWin.setOpen(true);
    }

    if (shouldShare) {
      sendSyncAction({
        action: 'handout:launch',
        handoutId: target.id,
        x: options?.x,
        y: options?.y,
      });
    }
  }

  function closeLaunchedHandout(handoutId: number): void {
    const entry = launchedViewers.get(handoutId);
    if (!entry) return;
    entry.win.body
      .querySelectorAll<HTMLMediaElement>('video, audio')
      .forEach((m) => m.pause());
    entry.win.body
      .querySelectorAll<HTMLIFrameElement>('iframe')
      .forEach((f) => {
        f.src = 'about:blank';
      });
    entry.win.setOpen(false, true);
    entry.win.win.remove();
    launchedViewers.delete(handoutId);
  }

  async function refresh(): Promise<void> {
    if (!runtime.currentUser || !runtime.currentUser.campaignId) return;
    try {
      const { handouts } = await api.listHandouts();
      items = handouts;
      callbacks?.onItemsChanged?.(items);
      renderExplorer();

      // Update or close any currently open floating viewer windows
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const [hid, entry] of launchedViewers) {
        const latest = byId.get(hid);
        if (!latest) {
          closeLaunchedHandout(hid);
        } else {
          entry.updateItem(latest);
        }
      }
    } catch {
      // ignore offline/unauthed
    }
  }

  function closeAllLaunchedHandouts(): void {
    for (const hid of Array.from(launchedViewers.keys())) {
      closeLaunchedHandout(hid);
    }
  }

  return {
    win,
    refresh,
    launchHandout,
    closeLaunchedHandout,
    closeAllLaunchedHandouts,
    getHandoutById: (id: number) => items.find((i) => i.id === id),
    getAllItems: () => items,
  };
}
