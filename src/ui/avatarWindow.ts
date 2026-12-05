import { api } from '../api';
import { computeAutoCenter, drawCircularAvatar } from '../avatarCenter';
import { draw } from '../renderer';
import { tokens } from '../state';
import { sendSyncAction } from '../sync';
import type { FloatingWindowInstance, Token } from '../types';
import { createFloatingWindow } from './floatingWindow';

let avatarWin: FloatingWindowInstance | null = null;
let activeTokenId: number | null = null;
let currentImg: HTMLImageElement | null = null;
let currentUrl: string | null = null;
let onAvatarOpenChange: (() => void) | undefined;

export function isAvatarWindowOpen(tokenId?: number): boolean {
  if (!avatarWin || !avatarWin.state.open) return false;
  return tokenId === undefined || activeTokenId === tokenId;
}

export function openAvatarWindow(
  token: Token,
  onSyncCharacterAvatar?: (
    characterId: number,
    avatarUrl: string | null,
    avatarX?: number,
    avatarY?: number,
    avatarZoom?: number
  ) => void,
  onOpenChange?: () => void
): void {
  onAvatarOpenChange = onOpenChange;

  if (avatarWin && avatarWin.state.open && activeTokenId === token.id) {
    avatarWin.setOpen(false);
    onAvatarOpenChange?.();
    return;
  }

  activeTokenId = token.id;

  if (!avatarWin) {
    avatarWin = createFloatingWindow({
      title: 'Avatar',
      x: Math.max(20, Math.round(window.innerWidth / 2 - 170)),
      y: 90,
      w: 340,
      h: 'auto',
      rotatable: true,
      collapsible: true,
      closable: true,
      defaultCollapsed: false,
      resizable: true,
      storageKey: 'avatar-win',
      onClose: () => {
        onAvatarOpenChange?.();
      },
    });
  }

  const win = avatarWin;
  win.setOpen(true);
  onAvatarOpenChange?.();
  win.body.textContent = '';

  const getToken = (): Token | undefined =>
    tokens.find((t) => t.id === activeTokenId);

  const titleEl = win.win.querySelector('.floating-win-title') as HTMLElement;
  if (titleEl) titleEl.textContent = `⠿ Avatar — ${token.label}`;

  const wrap = document.createElement('div');
  wrap.className = 'avatar-win-wrap';

  // 1. Preview Canvas (shows token ring + drag-to-move image)
  const previewWrap = document.createElement('div');
  previewWrap.className = 'avatar-preview-box';

  const previewCanvas = document.createElement('canvas');
  previewCanvas.width = 180;
  previewCanvas.height = 180;
  previewCanvas.className = 'avatar-preview-canvas';
  previewCanvas.title = 'Drag to move image inside token ring';
  previewWrap.appendChild(previewCanvas);

  const pCtx = previewCanvas.getContext('2d')!;

  function renderPreview(): void {
    const t = getToken();
    const w = previewCanvas.width;
    const h = previewCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = 74;

    pCtx.clearRect(0, 0, w, h);

    // Subtle checkerboard / dark backdrop outside ring
    pCtx.fillStyle = '#090d16';
    pCtx.fillRect(0, 0, w, h);

    // Inner token body
    pCtx.beginPath();
    pCtx.arc(cx, cy, r, 0, Math.PI * 2);
    pCtx.fillStyle = '#0f172a';
    pCtx.fill();

    if (currentImg && currentImg.complete && currentImg.naturalWidth > 0 && t) {
      drawCircularAvatar(
        pCtx,
        currentImg,
        cx,
        cy,
        r,
        t.avatarX ?? 0.5,
        t.avatarY ?? 0.38,
        t.avatarZoom ?? 1
      );
    }

    // Token outer ring
    pCtx.beginPath();
    pCtx.arc(cx, cy, r, 0, Math.PI * 2);
    pCtx.lineWidth = Math.max(4, r * 0.16);
    pCtx.strokeStyle = t?.color || '#22c55e';
    pCtx.stroke();
  }

  function pushAvatarUpdate(commit = true): void {
    const t = getToken();
    if (!t) return;
    renderPreview();
    draw();
    if (!commit) return;
    sendSyncAction({
      action: 'token:avatar',
      id: t.id,
      avatarUrl: t.avatarUrl ?? null,
      avatarX: t.avatarX,
      avatarY: t.avatarY,
      avatarZoom: t.avatarZoom,
    });
    if (t.characterId) {
      onSyncCharacterAvatar?.(
        t.characterId,
        t.avatarUrl ?? null,
        t.avatarX,
        t.avatarY,
        t.avatarZoom
      );
    }
  }

  function loadImageForPreview(url: string | null | undefined, autoCenter = false): void {
    if (!url) {
      currentImg = null;
      currentUrl = null;
      renderPreview();
      return;
    }
    if (currentUrl === url && currentImg) {
      if (autoCenter && currentImg.complete && currentImg.naturalWidth > 0) {
        const t = getToken();
        if (t) {
          const focus = computeAutoCenter(currentImg);
          t.avatarX = focus.x;
          t.avatarY = focus.y;
          t.avatarZoom = focus.zoom;
          zoomSlider.value = String(focus.zoom);
          zoomVal.textContent = `${focus.zoom.toFixed(2)}×`;
          pushAvatarUpdate(true);
        }
      } else {
        renderPreview();
      }
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      currentImg = img;
      currentUrl = url;
      const t = getToken();
      if (t && (autoCenter || t.avatarX === undefined || t.avatarY === undefined)) {
        const focus = computeAutoCenter(img);
        t.avatarX = focus.x;
        t.avatarY = focus.y;
        t.avatarZoom = focus.zoom;
        zoomSlider.value = String(focus.zoom);
        zoomVal.textContent = `${focus.zoom.toFixed(2)}×`;
        pushAvatarUpdate(true);
      } else {
        renderPreview();
      }
    };
    img.onerror = () => {
      statusEl.textContent = 'Could not load image.';
    };
    img.src = url;
  }

  // Drag-to-move inside preview canvas
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  previewCanvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    previewCanvas.style.cursor = 'grabbing';
    previewCanvas.setPointerCapture(e.pointerId);
  });

  previewCanvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const t = getToken();
    if (!t || !currentImg || !currentImg.naturalWidth) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;

    const diam = 148;
    const zoom = t.avatarZoom ?? 1;
    const scale =
      Math.max(diam / currentImg.naturalWidth, diam / currentImg.naturalHeight) *
      zoom;
    const drawW = currentImg.naturalWidth * scale;
    const drawH = currentImg.naturalHeight * scale;

    t.avatarX = Math.max(0, Math.min(1, (t.avatarX ?? 0.5) - dx / Math.max(1, drawW)));
    t.avatarY = Math.max(0, Math.min(1, (t.avatarY ?? 0.38) - dy / Math.max(1, drawH)));
    pushAvatarUpdate(false);
  });

  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    previewCanvas.style.cursor = 'grab';
    if (previewCanvas.hasPointerCapture(e.pointerId)) {
      previewCanvas.releasePointerCapture(e.pointerId);
    }
    pushAvatarUpdate(true);
  };
  previewCanvas.addEventListener('pointerup', endDrag);
  previewCanvas.addEventListener('pointercancel', endDrag);

  // 2. Zoom Slider + Auto-Center + Clear
  const zoomRow = document.createElement('div');
  zoomRow.className = 'panel-row';
  zoomRow.style.gap = '6px';

  const zoomLbl = document.createElement('span');
  zoomLbl.className = 'panel-label';
  zoomLbl.textContent = 'Zoom';

  const zoomSlider = document.createElement('input');
  zoomSlider.type = 'range';
  zoomSlider.min = '0.75';
  zoomSlider.max = '3';
  zoomSlider.step = '0.05';
  zoomSlider.value = String(token.avatarZoom ?? 1);
  zoomSlider.className = 'paint-slider';
  zoomSlider.style.flex = '1';

  const zoomVal = document.createElement('span');
  zoomVal.className = 'vtt-status-text';
  zoomVal.style.minWidth = '38px';
  zoomVal.textContent = `${Number(zoomSlider.value).toFixed(2)}×`;

  zoomSlider.addEventListener('input', () => {
    const t = getToken();
    if (!t) return;
    t.avatarZoom = Number(zoomSlider.value) || 1;
    zoomVal.textContent = `${t.avatarZoom.toFixed(2)}×`;
    pushAvatarUpdate(false);
  });
  zoomSlider.addEventListener('change', () => {
    pushAvatarUpdate(true);
  });
  zoomRow.append(zoomLbl, zoomSlider, zoomVal);

  const btnRow = document.createElement('div');
  btnRow.className = 'panel-row';
  btnRow.style.gap = '6px';

  const autoBtn = document.createElement('button');
  autoBtn.type = 'button';
  autoBtn.className = 'mini-btn';
  autoBtn.style.flex = '1';
  autoBtn.textContent = 'Auto-Center';
  autoBtn.addEventListener('click', () => {
    const t = getToken();
    if (!t?.avatarUrl) return;
    loadImageForPreview(t.avatarUrl, true);
  });

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'mini-btn';
  clearBtn.textContent = 'Clear';
  clearBtn.addEventListener('click', () => {
    const t = getToken();
    if (!t) return;
    t.avatarUrl = null;
    t.avatarX = undefined;
    t.avatarY = undefined;
    t.avatarZoom = undefined;
    urlIn.value = '';
    currentImg = null;
    currentUrl = null;
    pushAvatarUpdate(true);
  });
  btnRow.append(autoBtn, clearBtn);

  // 3. Load Image by URL / Path (like Menu > Scene > Load Map)
  const loadForm = document.createElement('form');
  loadForm.className = 'panel-row';
  loadForm.style.gap = '6px';

  const urlIn = document.createElement('input');
  urlIn.type = 'text';
  urlIn.className = 'vtt-input';
  urlIn.style.flex = '1';
  urlIn.style.minWidth = '0';
  urlIn.placeholder = '/images/codex/b1/aboleth.png or URL...';
  urlIn.value = token.avatarUrl ?? '';

  const loadBtn = document.createElement('button');
  loadBtn.type = 'submit';
  loadBtn.className = 'mini-btn';
  loadBtn.textContent = 'Load';
  loadForm.append(urlIn, loadBtn);

  loadForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const url = urlIn.value.trim();
    if (!url) return;
    const t = getToken();
    if (!t) return;
    statusEl.textContent = '';
    t.avatarUrl = url;
    t.avatarX = undefined;
    t.avatarY = undefined;
    t.avatarZoom = undefined;
    loadImageForPreview(url, true);
  });

  // 4. Upload Image File + Choose from Journal
  const uploadRow = document.createElement('div');
  uploadRow.className = 'panel-row';
  uploadRow.style.gap = '6px';

  const fileIn = document.createElement('input');
  fileIn.type = 'file';
  fileIn.accept = 'image/png,image/jpeg,image/webp,image/gif';
  fileIn.style.display = 'none';

  const uploadBtn = document.createElement('button');
  uploadBtn.type = 'button';
  uploadBtn.className = 'mini-btn';
  uploadBtn.style.flex = '1';
  uploadBtn.textContent = 'Upload Image';
  uploadBtn.addEventListener('click', () => fileIn.click());

  const journalBtn = document.createElement('button');
  journalBtn.type = 'button';
  journalBtn.className = 'mini-btn';
  journalBtn.style.flex = '1';
  journalBtn.textContent = 'Choose from Journal';
  journalBtn.title = 'Pick any saved Avatar or Image from the Journal';

  const galleryBox = document.createElement('div');
  galleryBox.className = 'avatar-journal-gallery';
  galleryBox.style.display = 'none';

  async function populateJournalGallery(): Promise<void> {
    galleryBox.textContent = 'Loading saved images...';
    try {
      const { handouts } = await api.listHandouts();
      const imageItems = handouts.filter(
        (h) =>
          h.nodeType === 'file' &&
          h.fileKind === 'image' &&
          Boolean(h.fileUrl || h.externalUrl)
      );
      imageItems.sort((a, b) => {
        const aIsAv =
          Boolean(a.linkedAvatarFile) ||
          (a.tags ?? '').toLowerCase().includes('avatar')
            ? 0
            : 1;
        const bIsAv =
          Boolean(b.linkedAvatarFile) ||
          (b.tags ?? '').toLowerCase().includes('avatar')
            ? 0
            : 1;
        if (aIsAv !== bIsAv) return aIsAv - bIsAv;
        return a.name.localeCompare(b.name);
      });

      galleryBox.textContent = '';
      if (imageItems.length === 0) {
        galleryBox.textContent = 'No saved images in Journal yet.';
        return;
      }

      for (const item of imageItems) {
        const src = item.linkedAvatarFile
          ? `/api/avatars/${item.linkedAvatarFile}`
          : item.fileUrl || item.externalUrl || '';
        if (!src) continue;

        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'avatar-journal-item';
        card.title = item.name;

        const thumb = document.createElement('img');
        thumb.src = src;
        thumb.alt = item.name;
        thumb.loading = 'lazy';

        const lbl = document.createElement('span');
        lbl.className = 'u-truncate';
        lbl.style.maxWidth = '56px';
        lbl.textContent = item.name;

        card.append(thumb, lbl);
        card.addEventListener('click', () => {
          const t = getToken();
          if (!t) return;
          urlIn.value = src;
          t.avatarUrl = src;
          t.avatarX = undefined;
          t.avatarY = undefined;
          t.avatarZoom = undefined;
          statusEl.textContent = '';
          loadImageForPreview(src, true);
        });
        galleryBox.appendChild(card);
      }
    } catch {
      galleryBox.textContent = 'Could not load Journal images.';
    }
  }

  journalBtn.addEventListener('click', () => {
    const opening = galleryBox.style.display === 'none';
    galleryBox.style.display = opening ? 'grid' : 'none';
    journalBtn.classList.toggle('active', opening);
    if (opening) {
      void populateJournalGallery();
    }
  });

  fileIn.addEventListener('change', async () => {
    const file = fileIn.files?.[0];
    if (!file) return;
    fileIn.value = '';
    statusEl.textContent = 'Uploading...';
    try {
      const { url } = await api.uploadAvatar(file);
      const t = getToken();
      if (!t) return;
      urlIn.value = url;
      t.avatarUrl = url;
      t.avatarX = undefined;
      t.avatarY = undefined;
      t.avatarZoom = undefined;
      statusEl.textContent = '';
      loadImageForPreview(url, true);
      if (galleryBox.style.display !== 'none') {
        void populateJournalGallery();
      }
    } catch {
      statusEl.textContent = 'Upload failed.';
    }
  });
  uploadRow.append(uploadBtn, journalBtn, fileIn);

  const statusEl = document.createElement('div');
  statusEl.className = 'vtt-status-text';

  wrap.append(
    previewWrap,
    zoomRow,
    btnRow,
    loadForm,
    uploadRow,
    galleryBox,
    statusEl
  );
  win.body.appendChild(wrap);

  loadImageForPreview(token.avatarUrl, false);
  renderPreview();
}
