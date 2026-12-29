import { api } from '../api';
import { placeMapObjectAt, syncMapObjectsToServer } from '../mapObjects';
import { draw } from '../renderer';
import { camera, mapObjects, runtime } from '../state';
import type { HandoutItem } from '../types';

export interface ObjectsPanelController {
  syncUI: () => void;
  refreshAssets: () => Promise<void>;
}

function isMediaHandout(h: HandoutItem): boolean {
  if (h.nodeType !== 'file') return false;
  if (h.fileKind === 'image' || h.fileKind === 'video') return true;
  const mime = (h.mime || '').toLowerCase();
  return mime.startsWith('image/') || mime.startsWith('video/');
}

function getMediaKind(h: HandoutItem): 'image' | 'video' {
  if (h.fileKind === 'video' || (h.mime || '').toLowerCase().startsWith('video/')) {
    return 'video';
  }
  return 'image';
}

function getHandoutAssetUrl(h: HandoutItem): string {
  if (h.externalUrl) return h.externalUrl;
  return `/api/handouts/${h.id}/file`;
}

export function populateObjectsPanel(
  container: HTMLElement,
  callbacks: {
    onStartPlaceObject: () => void;
    onSelectionChanged: () => void;
    onHandoutsChanged?: () => void;
  }
): ObjectsPanelController {
  container.textContent = '';

  let cachedAssets: HandoutItem[] = [];
  let filterMode: 'all' | 'object' = 'all';

  // Upload row
  const uploadRow = document.createElement('div');
  uploadRow.className = 'panel-row';
  uploadRow.style.gap = '6px';

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*,video/webm,video/mp4,.webm,.mp4,.gif,.webp,.png,.jpg,.jpeg';
  fileInput.multiple = true;
  fileInput.style.display = 'none';

  const uploadBtn = document.createElement('button');
  uploadBtn.type = 'button';
  uploadBtn.className = 'mini-btn';
  uploadBtn.style.flex = '1';
  uploadBtn.textContent = '+ Upload Object Asset';
  uploadBtn.title = 'Upload static image or animated video (saved to Journal)';
  uploadBtn.addEventListener('click', () => fileInput.click());

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'mini-btn';
  refreshBtn.textContent = '↻';
  refreshBtn.title = 'Refresh Journal assets';
  refreshBtn.addEventListener('click', () => void refreshAssets());

  uploadRow.append(fileInput, uploadBtn, refreshBtn);

  const statusEl = document.createElement('div');
  statusEl.className = 'vtt-status-text';

  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    if (files.length === 0) return;
    uploadBtn.disabled = true;
    statusEl.textContent = `Uploading ${files.length} asset(s)...`;
    let ok = 0;
    for (const f of files) {
      try {
        const { handout } = await api.uploadHandoutFile(f, {
          visibleToPlayers: true,
        });
        await api.updateHandout(handout.id, { tags: 'object' }).catch(() => {});
        ok++;
      } catch (err) {
        statusEl.textContent = `Upload failed: ${err instanceof Error ? err.message : 'error'}`;
      }
    }
    uploadBtn.disabled = false;
    if (ok > 0) {
      statusEl.textContent = `Uploaded ${ok} asset(s) to Journal.`;
      await refreshAssets();
      callbacks.onHandoutsChanged?.();
    }
  });

  // Asset filter & search
  const filterRow = document.createElement('div');
  filterRow.className = 'panel-row';
  filterRow.style.gap = '4px';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'mini-btn mini-btn-xs active';
  allBtn.textContent = 'All Journal Media';

  const objOnlyBtn = document.createElement('button');
  objOnlyBtn.type = 'button';
  objOnlyBtn.className = 'mini-btn mini-btn-xs';
  objOnlyBtn.textContent = 'Objects Tag';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'vtt-input';
  searchInput.placeholder = 'Search Journal assets...';

  allBtn.addEventListener('click', () => {
    filterMode = 'all';
    allBtn.classList.add('active');
    objOnlyBtn.classList.remove('active');
    renderAssets();
  });
  objOnlyBtn.addEventListener('click', () => {
    filterMode = 'object';
    objOnlyBtn.classList.add('active');
    allBtn.classList.remove('active');
    renderAssets();
  });
  searchInput.addEventListener('input', () => renderAssets());

  filterRow.append(allBtn, objOnlyBtn);

  const assetListEl = document.createElement('div');
  assetListEl.className = 'vtt-list';
  assetListEl.style.maxHeight = '180px';
  assetListEl.style.overflowY = 'auto';

  const divider = document.createElement('hr');
  divider.className = 'paint-divider';

  const placedHdr = document.createElement('div');
  placedHdr.className = 'panel-label';
  placedHdr.textContent = 'Placed Objects on Scene';

  const placedListEl = document.createElement('div');
  placedListEl.className = 'vtt-list';
  placedListEl.style.maxHeight = '160px';
  placedListEl.style.overflowY = 'auto';

  container.append(
    uploadRow,
    statusEl,
    filterRow,
    searchInput,
    assetListEl,
    divider,
    placedHdr,
    placedListEl
  );

  function renderAssets(): void {
    assetListEl.textContent = '';
    const q = searchInput.value.trim().toLowerCase();
    const list = cachedAssets.filter((h) => {
      if (filterMode === 'object') {
        const tags = (h.tags || '').toLowerCase();
        if (!tags.includes('object')) return false;
      }
      if (q && !h.name.toLowerCase().includes(q)) return false;
      return true;
    });

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vtt-status-text';
      empty.textContent =
        filterMode === 'object'
          ? 'No assets tagged "object". Switch to "All Journal Media" or upload one above.'
          : 'No image/video assets in Journal yet. Upload one above or in Journal.';
      assetListEl.appendChild(empty);
      return;
    }

    for (const h of list) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';

      const mediaKind = getMediaKind(h);
      const url = getHandoutAssetUrl(h);

      const left = document.createElement('div');
      left.className = 'panel-row';
      left.style.flex = '1';
      left.style.minWidth = '0';
      left.style.gap = '6px';

      if (mediaKind === 'image') {
        const thumb = document.createElement('img');
        thumb.src = url;
        thumb.alt = h.name;
        thumb.style.width = '24px';
        thumb.style.height = '24px';
        thumb.style.objectFit = 'cover';
        thumb.style.borderRadius = '3px';
        thumb.style.flexShrink = '0';
        left.appendChild(thumb);
      } else {
        const icon = document.createElement('span');
        icon.textContent = '🎬';
        icon.style.flexShrink = '0';
        left.appendChild(icon);
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'u-truncate';
      nameEl.textContent = h.name;
      nameEl.title = h.name;
      left.appendChild(nameEl);

      const acts = document.createElement('div');
      acts.className = 'panel-row';
      acts.style.flexShrink = '0';
      acts.style.gap = '4px';

      const placeBtn = document.createElement('button');
      placeBtn.type = 'button';
      placeBtn.className = 'mini-btn';
      placeBtn.textContent = 'Place';
      placeBtn.title = 'Click on the map to place this object';
      placeBtn.addEventListener('click', () => {
        runtime.pendingMapObject = {
          name: h.name.replace(/\.[^.]+$/, ''),
          assetUrl: url,
          mediaKind,
          handoutId: h.id,
        };
        statusEl.textContent = `Click on map to place "${h.name}" (Right-click to cancel).`;
        callbacks.onStartPlaceObject();
      });

      const dropBtn = document.createElement('button');
      dropBtn.type = 'button';
      dropBtn.className = 'mini-btn';
      dropBtn.textContent = '+';
      dropBtn.title = 'Add immediately at viewport center';
      dropBtn.addEventListener('click', () => {
        const cx = (window.innerWidth / 2 - camera.x) / camera.zoom;
        const cy = (window.innerHeight / 2 - camera.y) / camera.zoom;
        placeMapObjectAt(
          {
            name: h.name.replace(/\.[^.]+$/, ''),
            assetUrl: url,
            mediaKind,
            handoutId: h.id,
          },
          cx,
          cy
        );
        syncUI();
        callbacks.onSelectionChanged();
        draw();
      });

      acts.append(placeBtn, dropBtn);
      row.append(left, acts);
      assetListEl.appendChild(row);
    }
  }

  function syncUI(): void {
    placedHdr.textContent = `Placed Objects on Scene (${mapObjects.length})`;
    placedListEl.textContent = '';

    if (mapObjects.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vtt-status-text';
      empty.textContent = 'No objects placed on this scene.';
      placedListEl.appendChild(empty);
      return;
    }

    for (const obj of mapObjects) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';
      if (obj.id === runtime.selectedMapObjectId) row.classList.add('active');

      const selectObj = () => {
        if (runtime.selectedMapObjectId === obj.id) return;
        runtime.selectedMapObjectId = obj.id;
        runtime.selectedTokenId = null;
        runtime.selectedLightId = null;
        runtime.selectedPaintObjectId = null;
        runtime.selectedWallId = null;
        runtime.selectedAutomationId = null;
        runtime.selectedTemplateId = null;
        placedListEl
          .querySelectorAll('.vtt-list-item.active')
          .forEach((el) => el.classList.remove('active'));
        row.classList.add('active');
        callbacks.onSelectionChanged();
        draw();
      };

      const nameIn = document.createElement('input');
      nameIn.type = 'text';
      nameIn.className = 'pf-line-input';
      nameIn.value = obj.name || 'Map Object';
      nameIn.title = 'Click to select or rename object';
      nameIn.style.flex = '1';
      nameIn.style.minWidth = '0';

      const commitRename = () => {
        const next = nameIn.value.trim().slice(0, 64);
        if (!next) {
          nameIn.value = obj.name || 'Map Object';
          return;
        }
        if (next === obj.name) return;
        obj.name = next;
        syncMapObjectsToServer();
        callbacks.onSelectionChanged();
      };

      nameIn.addEventListener('focus', selectObj);
      nameIn.addEventListener('change', commitRename);
      nameIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commitRename();
          nameIn.blur();
        } else if (e.key === 'Escape') {
          nameIn.value = obj.name || 'Map Object';
          nameIn.blur();
        }
      });

      const flags = [
        obj.mediaKind === 'video' ? '🎬' : '',
        obj.hidden ? 'Hidden' : '',
        obj.locked ? 'Locked' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.title = 'Delete object';
      delBtn.addEventListener('click', () => {
        const idx = mapObjects.findIndex((o) => o.id === obj.id);
        if (idx !== -1) mapObjects.splice(idx, 1);
        if (runtime.selectedMapObjectId === obj.id) {
          runtime.selectedMapObjectId = null;
        }
        syncMapObjectsToServer();
        syncUI();
        callbacks.onSelectionChanged();
        draw();
      });

      if (flags) {
        const flagEl = document.createElement('span');
        flagEl.className = 'vtt-status-text';
        flagEl.style.flexShrink = '0';
        flagEl.textContent = flags;
        flagEl.style.cursor = 'pointer';
        flagEl.addEventListener('click', selectObj);
        row.append(nameIn, flagEl, delBtn);
      } else {
        row.append(nameIn, delBtn);
      }
      placedListEl.appendChild(row);
    }
  }

  async function refreshAssets(): Promise<void> {
    if (!runtime.currentUser) return;
    try {
      const { handouts } = await api.listHandouts();
      cachedAssets = handouts.filter(isMediaHandout);
      renderAssets();
    } catch {
      // ignore if not in campaign yet
    }
  }

  syncUI();
  return { syncUI, refreshAssets };
}
