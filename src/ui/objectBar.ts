import { api } from '../api';
import {
  beginAutomationTestFireHide,
  evaluateDoorInteractionAutomations,
  getAutomationRadiusPx,
  getAutomationRotationRad,
  isAutomationRevealedToPlayers,
  resolveAutomationOrigin,
  setAutomationRotationRad,
  syncAutomationsToServer,
  toggleAutomationRevealedToPlayers,
  triggerAutomationNow,
} from '../automations/automationEngine';
import {
  findTokenAt,
  getTokensInSpellTemplate,
  resolveTemplateOrigin,
} from '../geometry';
import { syncMapObjectsToServer } from '../mapObjects';
import { getPaintObjectBounds, markPaintChanged } from '../paint/paintEngine';
import {
  draw,
  invalidateLosCache,
  isLightVisibleToPlayers,
  isTokenVisibleToPlayers,
} from '../renderer';
import {
  PF1E_SIZES,
  activeVfx,
  automations,
  camera,
  canControlToken,
  getPf1eSizeForToken,
  getTokenRadius,
  getTokenRadiusForPf1eSize,
  grid,
  isEffectiveGmMapView,
  isPcToken,
  lights,
  mapObjects,
  paintObjects,
  resolveTokenVision,
  rulesConfig,
  runtime,
  snapToGrid,
  spellTemplates,
  tokens,
  walls,
} from '../state';
import { sendSyncAction } from '../sync';
import { getSelectedGizmoBox } from '../transformGizmo';
import {
  type FloatingWindowInstance,
  type Pf1eSize,
  type SceneAutomation,
  type Token,
  type TokenVisionSetting,
  type WallSegment,
} from '../types';
import {
  getSelectedWalls,
  getWallMidHandle,
  hasTouchingOtherWalls,
  isWallCurved,
  regroupConnectedForSelectedWall,
  ungroupSelectedWalls,
} from '../wallTools';
import { isAvatarWindowOpen } from './avatarWindow';
import { isCharacterSheetOpen } from './characterSheet';
import { createFloatingWindow } from './floatingWindow';
import {
  computeDynamicObjectBarPosition,
  computeRotatedAabb,
  rectArea,
  rectContains,
  type PlacementObstacle,
  type ScreenRect,
} from './objectBarPlacement';
import {
  formatTokenControlButtonLabel,
  renderTokenControlPicker,
} from './tokenControlPicker';

export interface ObjectBarController {
  sync: (reposition?: boolean) => void;
}

export function createObjectBar(callbacks: {
  onDelete: () => void;
  onLightsChanged: () => void;
  onAutomationsChanged?: () => void;
  onObjectsChanged?: () => void;
  onEditAutomation?: (auto: SceneAutomation) => void;
  onOpenCharacterSheet?: (characterId: number) => void;
  onOpenAvatar?: (token: Token) => void;
}): ObjectBarController {
  interface PinnedTokenBarEntry {
    tokenId: number;
    win: FloatingWindowInstance;
    titleEl: HTMLElement;
    headerBadge: HTMLElement;
  }

  const pinnedTokenBars = new Map<number, PinnedTokenBarEntry>();
  let lastSelectionKey: string | null = null;
  let lastTargetCenter: { x: number; y: number } | null = null;
  let userMovedBar = false;

  function resetManualMoveTracking(): void {
    lastSelectionKey = null;
    lastTargetCenter = null;
    userMovedBar = false;
  }

  function attachHeaderBadge(targetWin: FloatingWindowInstance): {
    headerEl: HTMLElement;
    titleEl: HTMLElement;
    headerBadge: HTMLElement;
  } {
    const hEl = targetWin.win.querySelector('.floating-win-header') as HTMLElement;
    const tEl = targetWin.win.querySelector('.floating-win-title') as HTMLElement;
    const badge = document.createElement('span');
    badge.className = 'vtt-badge';
    const hActions = hEl.querySelector('.floating-win-actions');
    if (hActions) {
      hEl.insertBefore(badge, hActions);
    } else {
      hEl.appendChild(badge);
    }
    return { headerEl: hEl, titleEl: tEl, headerBadge: badge };
  }

  const barWin = createFloatingWindow({
    title: 'Object',
    x: 200,
    y: 200,
    w: 'auto',
    h: 'auto',
    rotatable: true,
    pinnable: true,
    collapsible: false,
    closable: false,
    defaultCollapsed: false,
    resizable: false,
    onPinChange: (pinned) => {
      if (pinned && runtime.selectedTokenId !== null) {
        const tok = tokens.find((t) => t.id === runtime.selectedTokenId);
        if (tok) {
          promoteActiveBarToPinnedToken(tok);
          return;
        }
      }
      if (!pinned) {
        sync(false);
      }
    },
    onMove: () => {
      userMovedBar = true;
    },
  });
  barWin.win.classList.add('bar-layout', 'object-bar');

  const { titleEl, headerBadge } = attachHeaderBadge(barWin);

  function addActionBtnTo(
    bodyEl: HTMLElement,
    label: string,
    onClick: (btn: HTMLButtonElement) => void,
    active = false
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vtt-bar-btn';
    if (active) btn.classList.add('active');
    btn.textContent = label;
    btn.addEventListener('click', () => onClick(btn));
    bodyEl.appendChild(btn);
    return btn;
  }

  function addActionBtn(
    label: string,
    onClick: (btn: HTMLButtonElement) => void,
    active = false
  ): HTMLButtonElement {
    return addActionBtnTo(barWin.body, label, onClick, active);
  }

  let controlPopover: HTMLDivElement | null = null;
  let controlPopoverTokenId: number | null = null;

  function closeControlPopover(): void {
    if (controlPopover) {
      controlPopover.remove();
      controlPopover = null;
    }
    controlPopoverTokenId = null;
  }

  function isNodeInsideAnyBar(target: Node): boolean {
    if (barWin.win.contains(target)) return true;
    for (const entry of pinnedTokenBars.values()) {
      if (entry.win.win.contains(target)) return true;
    }
    return false;
  }

  window.addEventListener('pointerdown', (e) => {
    if (!controlPopover) return;
    const target = e.target as Node | null;
    if (target && (controlPopover.contains(target) || isNodeInsideAnyBar(target))) {
      return;
    }
    closeControlPopover();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && controlPopover) {
      closeControlPopover();
    }
  });

  function removePinnedTokenBar(tokenId: number): void {
    const entry = pinnedTokenBars.get(tokenId);
    if (!entry) return;
    if (controlPopoverTokenId === tokenId) {
      closeControlPopover();
    }
    entry.win.win.remove();
    pinnedTokenBars.delete(tokenId);
  }

  function promoteActiveBarToPinnedToken(tok: Token): void {
    if (pinnedTokenBars.has(tok.id)) {
      barWin.state.pinned = false;
      barWin.setOpen(false, true);
      barWin.render();
      return;
    }
    const pinnedWin = createFloatingWindow({
      title: tok.label,
      x: barWin.state.x,
      y: barWin.state.y,
      w: 'auto',
      h: 'auto',
      rotatable: true,
      pinnable: true,
      collapsible: false,
      closable: false,
      defaultCollapsed: false,
      defaultPinned: true,
      resizable: false,
      onPinChange: (stillPinned) => {
        if (!stillPinned) {
          removePinnedTokenBar(tok.id);
          if (runtime.selectedTokenId === tok.id) {
            sync(true);
          }
        }
      },
    });
    pinnedWin.win.classList.add('bar-layout', 'object-bar', 'pinned-token-bar');
    pinnedWin.state.rotation = barWin.state.rotation;

    const { headerEl: pHeader, titleEl: pTitle, headerBadge: pBadge } =
      attachHeaderBadge(pinnedWin);

    pHeader.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest('button')) return;
      if (tokens.some((t) => t.id === tok.id)) {
        runtime.selectedTokenId = tok.id;
        runtime.selectedLightId = null;
        runtime.selectedPaintObjectId = null;
        runtime.selectedWallId = null;
        runtime.selectedAutomationId = null;
        draw();
      }
    });

    const entry: PinnedTokenBarEntry = {
      tokenId: tok.id,
      win: pinnedWin,
      titleEl: pTitle,
      headerBadge: pBadge,
    };
    pinnedTokenBars.set(tok.id, entry);

    populateTokenBar(pinnedWin, pTitle, pBadge, tok, true);
    pinnedWin.setOpen(true);
    pinnedWin.render();
    pinnedWin.win.style.width = 'auto';

    // Reset the dynamic bar so it is ready to launch for any other token
    resetManualMoveTracking();
    barWin.state.pinned = false;
    barWin.state.rotation = 0;
    barWin.setOpen(false, true);
    barWin.render();
  }

  function populateTokenBar(
    targetWin: FloatingWindowInstance,
    targetTitleEl: HTMLElement,
    targetBadgeEl: HTMLElement,
    t: Token,
    isPinnedBar: boolean
  ): void {
    const isGm = isEffectiveGmMapView();
    targetWin.body.textContent = '';
    targetTitleEl.textContent = `⠿ ${t.label}`;
    targetBadgeEl.textContent = 'Token';

    if (t.characterId && canControlToken(t)) {
      addActionBtnTo(
        targetWin.body,
        'Sheet',
        () => {
          callbacks.onOpenCharacterSheet?.(t.characterId!);
        },
        isCharacterSheetOpen(t.characterId)
      );
    }

    const attachedLights = lights.filter((l) => l.attachedTokenId === t.id);
    for (const l of attachedLights) {
      addActionBtnTo(
        targetWin.body,
        `${l.name}: ${l.enabled ? 'On' : 'Off'}`,
        () => {
          l.enabled = !l.enabled;
          invalidateLosCache();
          sendSyncAction({ action: 'lights:sync', lights });
          callbacks.onLightsChanged();
          sync(false);
          draw();
        },
        l.enabled
      );
      if (canControlToken(t)) {
        addActionBtnTo(targetWin.body, 'Detach', () => {
          const offset = (t.size ?? getTokenRadius()) + grid.size * 0.35;
          l.x = Math.round((t.x + offset) * 10) / 10;
          l.y = Math.round(t.y * 10) / 10;
          l.attachedTokenId = null;
          invalidateLosCache();
          sendSyncAction({ action: 'lights:sync', lights });
          callbacks.onLightsChanged();
          sync(false);
          draw();
        });
      }
    }

    if (isGm && !isPcToken(t)) {
      addActionBtnTo(
        targetWin.body,
        t.hidden ? 'Hidden' : 'Visible',
        () => {
          t.hidden = !t.hidden;
          sendSyncAction({
            action: 'token:hidden',
            id: t.id,
            hidden: Boolean(t.hidden),
          });
          sync(false);
          draw();
        },
        !t.hidden
      );
    }

    if (isGm) {
      addActionBtnTo(
        targetWin.body,
        formatTokenControlButtonLabel(t),
        (btn) => {
          toggleControlPopover(t, btn);
        },
        Array.isArray(t.controlledBy) || controlPopoverTokenId === t.id
      );

      const sizeSelect = document.createElement('select');
      sizeSelect.className = 'vtt-bar-select';
      sizeSelect.title = 'Pathfinder token size';
      sizeSelect.setAttribute('aria-label', 'Token size');
      for (const sz of PF1E_SIZES) {
        const opt = document.createElement('option');
        opt.value = sz;
        opt.textContent = sz;
        sizeSelect.appendChild(opt);
      }
      sizeSelect.value = getPf1eSizeForToken(t);
      sizeSelect.addEventListener('change', () => {
        const nextPfSize = sizeSelect.value as Pf1eSize;
        t.size = Math.round(getTokenRadiusForPf1eSize(nextPfSize) * 10) / 10;
        snapToGrid(t);
        invalidateLosCache();
        sendSyncAction({
          action: 'token:move',
          id: t.id,
          x: Math.round(t.x * 10) / 10,
          y: Math.round(t.y * 10) / 10,
          size: t.size,
          dragging: false,
        });
        sync(!isPinnedBar);
        draw();
      });
      targetWin.body.appendChild(sizeSelect);

      const visionSelect = document.createElement('select');
      visionSelect.className = 'vtt-bar-select';
      visionSelect.title = 'Token vision';
      visionSelect.setAttribute('aria-label', 'Token vision');
      const visionOpts: Array<[TokenVisionSetting, string]> = [
        ['normal', 'Normal'],
        ['low-light', 'Low-Light'],
        ['darkvision', 'Darkvision'],
      ];
      for (const [val, lbl] of visionOpts) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = lbl;
        visionSelect.appendChild(opt);
      }
      if (
        t.vision === 'normal' ||
        t.vision === 'low-light' ||
        t.vision === 'darkvision'
      ) {
        visionSelect.value = t.vision;
      } else {
        const res = resolveTokenVision(t);
        visionSelect.value =
          res.darkvisionFt > 0
            ? 'darkvision'
            : res.lowLight
              ? 'low-light'
              : 'normal';
      }
      visionSelect.addEventListener('change', () => {
        const nextVision = visionSelect.value as TokenVisionSetting;
        t.vision = nextVision;
        invalidateLosCache();
        sendSyncAction({
          action: 'token:vision',
          id: t.id,
          vision: nextVision,
        });
        callbacks.onLightsChanged();
        draw();
      });
      targetWin.body.appendChild(visionSelect);
    }

    if (canControlToken(t)) {
      addActionBtnTo(
        targetWin.body,
        'Avatar',
        () => {
          callbacks.onOpenAvatar?.(t);
        },
        isAvatarWindowOpen(t.id)
      );
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => {
        if (isPinnedBar) {
          sendSyncAction({ action: 'token:delete', id: t.id });
          if (runtime.selectedTokenId === t.id) {
            runtime.selectedTokenId = null;
          }
          removePinnedTokenBar(t.id);
          sync(false);
          draw();
        } else {
          callbacks.onDelete();
        }
      });
      targetWin.body.appendChild(delBtn);
    }

    targetWin.win.classList.toggle(
      'empty-body',
      targetWin.body.childElementCount === 0
    );
    targetWin.win.style.width = 'auto';
  }

  function toggleControlPopover(token: Token, anchorBtn: HTMLButtonElement): void {
    if (controlPopover && controlPopoverTokenId === token.id) {
      closeControlPopover();
      anchorBtn.classList.remove('active');
      return;
    }
    closeControlPopover();

    const pop = document.createElement('div');
    pop.className = 'token-control-popover';
    renderTokenControlPicker(pop, token, () => {
      anchorBtn.textContent = formatTokenControlButtonLabel(token);
      anchorBtn.classList.toggle(
        'active',
        Array.isArray(token.controlledBy) || controlPopoverTokenId === token.id
      );
    });
    document.body.appendChild(pop);

    const rect = anchorBtn.getBoundingClientRect();
    const popW = pop.offsetWidth || 220;
    const popH = pop.offsetHeight || 180;
    const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
    const top =
      rect.bottom + 6 + popH <= window.innerHeight - 8
        ? rect.bottom + 6
        : Math.max(8, rect.top - popH - 6);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;

    controlPopover = pop;
    controlPopoverTokenId = token.id;
    anchorBtn.classList.add('active');
  }

  function setHeaderBadge(label: string): void {
    headerBadge.textContent = label;
  }

  function getCanvasOffset(): { left: number; top: number } {
    const rect = document.getElementById('table')?.getBoundingClientRect();
    return {
      left: rect?.left ?? 0,
      top: rect?.top ?? 0,
    };
  }

  function worldPointToScreen(
    wx: number,
    wy: number,
    canvasOff: { left: number; top: number }
  ): { x: number; y: number } {
    return {
      x: wx * camera.zoom + camera.x + canvasOff.left,
      y: wy * camera.zoom + camera.y + canvasOff.top,
    };
  }

  function worldRectToScreen(
    wRect: ScreenRect,
    canvasOff: { left: number; top: number }
  ): ScreenRect {
    return {
      left: wRect.left * camera.zoom + camera.x + canvasOff.left,
      top: wRect.top * camera.zoom + camera.y + canvasOff.top,
      right: wRect.right * camera.zoom + camera.x + canvasOff.left,
      bottom: wRect.bottom * camera.zoom + camera.y + canvasOff.top,
    };
  }

  function getSelectedGizmoScreenRect(
    canvasOff: { left: number; top: number }
  ): ScreenRect | null {
    const box = getSelectedGizmoBox();
    if (!box) return null;

    const invZoom = 1 / Math.max(0.01, camera.zoom);
    const pad = 6 * invZoom;
    const hw = box.hw + pad;
    const hh = box.hh + pad;
    const handlePad = 4 * invZoom;
    const rotDist = 24 * invZoom;
    const knobR = 6 * invZoom;

    const localPoints: Array<[number, number]> = [
      [-(hw + handlePad), -(hh + handlePad)],
      [hw + handlePad, -(hh + handlePad)],
      [-(hw + handlePad), hh + handlePad],
      [hw + handlePad, hh + handlePad],
      [-knobR, -(hh + rotDist + knobR)],
      [knobR, -(hh + rotDist + knobR)],
    ];

    const cos = Math.cos(box.rotation);
    const sin = Math.sin(box.rotation);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [lx, ly] of localPoints) {
      const wx = box.cx + lx * cos - ly * sin;
      const wy = box.cy + lx * sin + ly * cos;
      const s = worldPointToScreen(wx, wy, canvasOff);
      minX = Math.min(minX, s.x);
      minY = Math.min(minY, s.y);
      maxX = Math.max(maxX, s.x);
      maxY = Math.max(maxY, s.y);
    }

    return { left: minX, top: minY, right: maxX, bottom: maxY };
  }

  interface SelectedTargetScreenInfo {
    key: string;
    targetRect: ScreenRect;
    gizmoRect: ScreenRect | null;
    canvasOff: { left: number; top: number };
  }

  function getSelectedTargetScreenInfo(): SelectedTargetScreenInfo | null {
    const canvasOff = getCanvasOffset();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (runtime.selectedTokenId !== null) {
      const t = tokens.find((tok) => tok.id === runtime.selectedTokenId);
      if (!t) return null;
      const r = t.size ?? getTokenRadius();
      const targetRect = worldRectToScreen(
        { left: t.x - r, top: t.y - r, right: t.x + r, bottom: t.y + r },
        canvasOff
      );
      return {
        key: `token:${t.id}`,
        targetRect,
        gizmoRect: getSelectedGizmoScreenRect(canvasOff),
        canvasOff,
      };
    }

    if (runtime.selectedLightId !== null) {
      const l = lights.find((li) => li.id === runtime.selectedLightId);
      if (!l) return null;
      const center = worldPointToScreen(l.x, l.y, canvasOff);
      const sr = Math.max(16, 18 * camera.zoom);
      return {
        key: `light:${l.id}`,
        targetRect: {
          left: center.x - sr,
          top: center.y - sr,
          right: center.x + sr,
          bottom: center.y + sr,
        },
        gizmoRect: null,
        canvasOff,
      };
    }

    if (runtime.selectedWallId !== null) {
      const selectedWalls = getSelectedWalls();
      if (selectedWalls.length === 0) return null;
      const wallBounds = (segs: WallSegment[]): ScreenRect => {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const w of segs) {
          const mid = getWallMidHandle(w);
          minX = Math.min(minX, w.x1, w.x2, mid.x);
          maxX = Math.max(maxX, w.x1, w.x2, mid.x);
          minY = Math.min(minY, w.y1, w.y2, mid.y);
          maxY = Math.max(maxY, w.y1, w.y2, mid.y);
        }
        const sr = worldRectToScreen(
          { left: minX, top: minY, right: maxX, bottom: maxY },
          canvasOff
        );
        return {
          left: sr.left - 12,
          top: sr.top - 12,
          right: sr.right + 12,
          bottom: sr.bottom + 12,
        };
      };

      let targetRect = wallBounds(selectedWalls);
      if (
        selectedWalls.length > 1 &&
        (targetRect.right - targetRect.left > vw * 0.55 ||
          targetRect.bottom - targetRect.top > vh * 0.55)
      ) {
        const primary = walls.find((seg) => seg.id === runtime.selectedWallId);
        if (primary) {
          targetRect = wallBounds([primary]);
        }
      }
      return {
        key: `wall:${runtime.selectedWallId}`,
        targetRect,
        gizmoRect: null,
        canvasOff,
      };
    }

    if (runtime.selectedPaintObjectId !== null) {
      const obj = paintObjects.find((o) => o.id === runtime.selectedPaintObjectId);
      if (!obj) return null;
      const b = getPaintObjectBounds(obj);
      const worldBox = computeRotatedAabb(
        b.x + b.w / 2,
        b.y + b.h / 2,
        Math.max(16, b.w),
        Math.max(16, b.h),
        obj.rotation ?? 0
      );
      return {
        key: `paint:${obj.id}`,
        targetRect: worldRectToScreen(worldBox, canvasOff),
        gizmoRect: getSelectedGizmoScreenRect(canvasOff),
        canvasOff,
      };
    }

    if (runtime.selectedAutomationId !== null) {
      const a = automations.find((au) => au.id === runtime.selectedAutomationId);
      if (!a) return null;
      const sh = a.shape;
      let worldBox: ScreenRect;
      if (sh.kind === 'rect') {
        worldBox = computeRotatedAabb(
          sh.x + sh.w / 2,
          sh.y + sh.h / 2,
          Math.max(24, Math.abs(sh.w)),
          Math.max(24, Math.abs(sh.h)),
          sh.rotation ?? 0
        );
      } else if (sh.kind === 'line') {
        const origin = resolveAutomationOrigin(sh);
        const halfW = Math.max(14, (grid.size * (sh.widthFt || 5)) / (rulesConfig.feetPerSquare || 5) / 2);
        const fullBox: ScreenRect = {
          left: Math.min(sh.x1, sh.x2) - halfW,
          top: Math.min(sh.y1, sh.y2) - halfW,
          right: Math.max(sh.x1, sh.x2) + halfW,
          bottom: Math.max(sh.y1, sh.y2) + halfW,
        };
        const srFull = worldRectToScreen(fullBox, canvasOff);
        if (
          srFull.right - srFull.left > vw * 0.55 ||
          srFull.bottom - srFull.top > vh * 0.55
        ) {
          const r = grid.size * 0.75;
          worldBox = {
            left: origin.x - r,
            top: origin.y - r,
            right: origin.x + r,
            bottom: origin.y + r,
          };
        } else {
          worldBox = fullBox;
        }
      } else {
        const origin = resolveAutomationOrigin(sh);
        const r = Math.min(
          Math.max(grid.size * 0.48, getAutomationRadiusPx(sh)),
          grid.size * 1.5
        );
        worldBox = {
          left: origin.x - r,
          top: origin.y - r,
          right: origin.x + r,
          bottom: origin.y + r,
        };
      }
      return {
        key: `automation:${a.id}`,
        targetRect: worldRectToScreen(worldBox, canvasOff),
        gizmoRect: getSelectedGizmoScreenRect(canvasOff),
        canvasOff,
      };
    }

    if (runtime.selectedMapObjectId !== null) {
      const obj = mapObjects.find((o) => o.id === runtime.selectedMapObjectId);
      if (!obj) return null;
      const worldBox = computeRotatedAabb(
        obj.x,
        obj.y,
        Math.max(24, obj.w),
        Math.max(24, obj.h),
        obj.rotation || 0
      );
      return {
        key: `mapObject:${obj.id}`,
        targetRect: worldRectToScreen(worldBox, canvasOff),
        gizmoRect: getSelectedGizmoScreenRect(canvasOff),
        canvasOff,
      };
    }

    if (runtime.selectedTemplateId !== null) {
      const tpl = spellTemplates.find((t) => t.id === runtime.selectedTemplateId);
      if (!tpl) return null;
      const origin = resolveTemplateOrigin(tpl);
      const center = worldPointToScreen(origin.x, origin.y, canvasOff);
      const sr = Math.max(20, grid.size * 0.5 * camera.zoom);
      return {
        key: `template:${tpl.id}`,
        targetRect: {
          left: center.x - sr,
          top: center.y - sr,
          right: center.x + sr,
          bottom: center.y + sr,
        },
        gizmoRect: null,
        canvasOff,
      };
    }

    return null;
  }

  function collectPlacementObstacles(
    sel: SelectedTargetScreenInfo
  ): PlacementObstacle[] {
    const obstacles: PlacementObstacle[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const viewportArea = Math.max(1, vw * vh);
    const isGm = isEffectiveGmMapView();

    // Other visible tokens
    for (const tok of tokens) {
      if (tok.id === runtime.selectedTokenId) continue;
      if (!isTokenVisibleToPlayers(tok)) continue;
      const r = tok.size ?? getTokenRadius();
      const rect = worldRectToScreen(
        {
          left: tok.x - r,
          top: tok.y - r,
          right: tok.x + r,
          bottom: tok.y + r,
        },
        sel.canvasOff
      );
      obstacles.push({ rect, kind: 'token' });
    }

    // Other visible discrete map objects (ignore giant floor/backdrop overlays that cover the target or >40% of screen)
    for (const obj of mapObjects) {
      if (obj.id === runtime.selectedMapObjectId) continue;
      if (obj.hidden && !isGm) continue;
      const worldBox = computeRotatedAabb(
        obj.x,
        obj.y,
        Math.max(12, obj.w),
        Math.max(12, obj.h),
        obj.rotation || 0
      );
      const rect = worldRectToScreen(worldBox, sel.canvasOff);
      if (rectContains(rect, sel.targetRect)) continue;
      if (rectArea(rect) > viewportArea * 0.4) continue;
      obstacles.push({ rect, kind: 'object' });
    }

    // Other visible unattached lights
    for (const l of lights) {
      if (l.attachedTokenId !== null) continue;
      if (l.id === runtime.selectedLightId) continue;
      if (!isLightVisibleToPlayers(l)) continue;
      const c = worldPointToScreen(l.x, l.y, sel.canvasOff);
      const sr = Math.max(14, 16 * camera.zoom);
      obstacles.push({
        rect: {
          left: c.x - sr,
          top: c.y - sr,
          right: c.x + sr,
          bottom: c.y + sr,
        },
        kind: 'light',
      });
    }

    // Other visible floating UI panels (VTT bar, Menu, Tools, pinned token bars, etc.)
    const wins = document.querySelectorAll<HTMLElement>('.floating-win');
    for (const el of wins) {
      if (el === barWin.win) continue;
      if (el.style.display === 'none' || el.offsetWidth === 0 || el.offsetHeight === 0) {
        continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      obstacles.push({
        rect: {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        },
        kind: 'ui',
      });
    }

    return obstacles;
  }

  function computeBarScreenPos(
    sel: SelectedTargetScreenInfo
  ): { x: number; y: number } {
    const barW = barWin.win.offsetWidth || 220;
    const barH = barWin.win.offsetHeight || 42;
    const twoGridPx = Math.max(16, Math.round(grid.size * camera.zoom * 2));
    const offsetX = Math.min(twoGridPx, Math.round(window.innerWidth * 0.35));
    const offsetY = Math.min(twoGridPx, Math.round(window.innerHeight * 0.35));
    const result = computeDynamicObjectBarPosition({
      targetRect: sel.targetRect,
      gizmoRect: sel.gizmoRect,
      barWidth: barW,
      barHeight: barH,
      barRotationDeg: barWin.state.rotation || 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      viewportMargin: 10,
      gap: 16,
      offsetX,
      offsetY,
      obstacles: collectPlacementObstacles(sel),
    });
    return { x: result.x, y: result.y };
  }

  function sync(reposition = true): void {
    // Sync all pinned token bars (and clean up any whose token was deleted)
    for (const [tokId, entry] of Array.from(pinnedTokenBars.entries())) {
      const tok = tokens.find((t) => t.id === tokId);
      if (!tok) {
        removePinnedTokenBar(tokId);
        continue;
      }
      populateTokenBar(entry.win, entry.titleEl, entry.headerBadge, tok, true);
      entry.win.render();
      entry.win.win.style.width = 'auto';
    }

    const isGm = isEffectiveGmMapView();

    if (
      controlPopoverTokenId !== null &&
      controlPopoverTokenId !== runtime.selectedTokenId &&
      !pinnedTokenBars.has(controlPopoverTokenId)
    ) {
      closeControlPopover();
    }

    if (runtime.selectedTokenId !== null) {
      const pinnedEntry = pinnedTokenBars.get(runtime.selectedTokenId);
      if (pinnedEntry) {
        if (!barWin.state.pinned) {
          resetManualMoveTracking();
          barWin.setOpen(false, true);
        }
        pinnedEntry.win.setOpen(true);
        return;
      }

      const t = tokens.find((tok) => tok.id === runtime.selectedTokenId);
      if (!t) {
        resetManualMoveTracking();
        closeControlPopover();
        barWin.setOpen(false);
        return;
      }
      populateTokenBar(barWin, titleEl, headerBadge, t, false);
    } else if (runtime.selectedLightId !== null) {
      barWin.body.textContent = '';
      const l = lights.find((li) => li.id === runtime.selectedLightId);
      if (!l) {
        barWin.setOpen(false);
        return;
      }
      titleEl.textContent = `⠿ ${l.name}`;
      setHeaderBadge('Light');
      addActionBtn(
        l.enabled ? 'On' : 'Off',
        () => {
          l.enabled = !l.enabled;
          invalidateLosCache();
          sendSyncAction({ action: 'lights:sync', lights });
          callbacks.onLightsChanged();
          sync(false);
          draw();
        },
        l.enabled
      );

      const overlapToken =
        l.attachedTokenId === null ? findTokenAt(l.x, l.y) : null;
      if (overlapToken) {
        addActionBtn('Attach', () => {
          l.attachedTokenId = overlapToken.id;
          l.x = overlapToken.x;
          l.y = overlapToken.y;
          runtime.selectedLightId = null;
          runtime.selectedTokenId = overlapToken.id;
          invalidateLosCache();
          sendSyncAction({ action: 'lights:sync', lights });
          callbacks.onLightsChanged();
          sync(true);
          draw();
        });
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', callbacks.onDelete);
      barWin.body.appendChild(delBtn);
    } else if (runtime.selectedWallId !== null) {
      barWin.body.textContent = '';
      const w = walls.find((seg) => seg.id === runtime.selectedWallId);
      const selectedWalls = getSelectedWalls();
      if (!w || selectedWalls.length === 0) {
        barWin.setOpen(false);
        return;
      }

      const syncWallsBatch = (list: WallSegment[]) => {
        if (list.length === 0) return;
        if (list.length === 1) {
          const item = list[0];
          sendSyncAction({
            action: 'wall:update',
            id: item.id,
            x1: item.x1,
            y1: item.y1,
            x2: item.x2,
            y2: item.y2,
            mx: item.mx ?? null,
            my: item.my ?? null,
            groupId: item.groupId ?? null,
            open: item.open,
            revealed: item.revealed,
          });
          return;
        }
        sendSyncAction({
          action: 'wall:update-many',
          walls: list.map((item) => ({
            id: item.id,
            x1: item.x1,
            y1: item.y1,
            x2: item.x2,
            y2: item.y2,
            mx: item.mx ?? null,
            my: item.my ?? null,
            groupId: item.groupId ?? null,
            open: item.open,
            revealed: item.revealed,
          })),
        });
      };

      if (w.type === 'door') {
        const isSecret = Boolean(w.secret);
        titleEl.textContent = '⠿';
        setHeaderBadge(isSecret ? 'Secret Door' : 'Door');

        const canToggle =
          rulesConfig.allowPlayerDoors || isGm;
        if (canToggle && (!isSecret || w.revealed || isGm)) {
          addActionBtn(
            w.open ? 'Open' : 'Closed',
            () => {
              if (!w.open && evaluateDoorInteractionAutomations(w)) {
                sync(false);
                draw();
                return;
              }
              w.open = !w.open;
              invalidateLosCache();
              sendSyncAction({ action: 'door:toggle', id: w.id });
              sync(false);
              draw();
            },
            w.open
          );
        }

        if (isSecret && isGm) {
          addActionBtn(
            w.revealed ? 'Visible' : 'Hidden',
            () => {
              w.revealed = !w.revealed;
              syncWallsBatch([w]);
              sync(false);
              draw();
            },
            Boolean(w.revealed)
          );
        }

        if (isGm && isWallCurved(w)) {
          addActionBtn('Straighten', () => {
            w.mx = null;
            w.my = null;
            invalidateLosCache();
            syncWallsBatch([w]);
            sync(false);
            draw();
          });
        }
      } else {
        titleEl.textContent = '⠿';
        const isGroup = selectedWalls.length > 1;
        setHeaderBadge(isGroup ? `Wall Group (${selectedWalls.length})` : 'Wall');

        if (isGm) {
          const curvedTargets = isWallCurved(w)
            ? [w]
            : selectedWalls.filter((sw) => isWallCurved(sw));
          if (curvedTargets.length > 0) {
            addActionBtn('Straighten', () => {
              for (const ct of curvedTargets) {
                ct.mx = null;
                ct.my = null;
              }
              invalidateLosCache();
              syncWallsBatch(curvedTargets);
              sync(false);
              draw();
            });
          }

          if (isGroup) {
            addActionBtn('Ungroup', () => {
              const changed = ungroupSelectedWalls();
              syncWallsBatch(changed);
              sync(true);
              draw();
            });
          } else if (hasTouchingOtherWalls(w)) {
            addActionBtn('Group', () => {
              const changed = regroupConnectedForSelectedWall();
              syncWallsBatch(changed);
              sync(true);
              draw();
            });
          }
        }
      }

      if (isGm) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-x';
        delBtn.textContent =
          w.type === 'wall' && selectedWalls.length > 1
            ? 'Delete Group'
            : 'Delete';
        delBtn.addEventListener('click', callbacks.onDelete);
        barWin.body.appendChild(delBtn);
      }
    } else if (runtime.selectedPaintObjectId !== null) {
      barWin.body.textContent = '';
      const obj = paintObjects.find((o) => o.id === runtime.selectedPaintObjectId);
      if (!obj) {
        barWin.setOpen(false);
        return;
      }
      const typeLabel =
        obj.type === 'brush'
          ? 'Brush'
          : obj.type === 'line'
          ? 'Line'
          : obj.type === 'rect'
          ? 'Rect'
          : obj.type === 'ellipse'
          ? 'Oval'
          : 'Text';
      titleEl.textContent =
        obj.type === 'text' ? `⠿ ${obj.text.slice(0, 14)}` : '⠿';
      setHeaderBadge(`Paint: ${typeLabel}`);

      if (isGm) {
        addActionBtn(
          obj.hiddenFromPlayers ? 'Hidden' : 'Visible',
          () => {
            obj.hiddenFromPlayers = !obj.hiddenFromPlayers;
            markPaintChanged();
            sync(false);
          },
          !obj.hiddenFromPlayers
        );
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', callbacks.onDelete);
      barWin.body.appendChild(delBtn);
    } else if (runtime.selectedAutomationId !== null) {
      barWin.body.textContent = '';
      const a = automations.find((au) => au.id === runtime.selectedAutomationId);
      if (!a) {
        barWin.setOpen(false);
        return;
      }
      titleEl.textContent = `⠿ ${a.name}`;
      setHeaderBadge('Automation');

      if (isGm) {
        addActionBtn(
          a.enabled ? 'On' : 'Off',
          () => {
            a.enabled = !a.enabled;
            syncAutomationsToServer();
            callbacks.onAutomationsChanged?.();
            sync(false);
          },
          a.enabled
        );

        addActionBtn(
          a.disarmed ? 'Disarmed' : 'Armed',
          () => {
            a.disarmed = !a.disarmed;
            syncAutomationsToServer();
            callbacks.onAutomationsChanged?.();
            sync(false);
          },
          !a.disarmed
        );

        const isRevealed = isAutomationRevealedToPlayers(a);
        addActionBtn(
          isRevealed ? 'Revealed' : 'Reveal',
          () => {
            toggleAutomationRevealedToPlayers(a);
            callbacks.onAutomationsChanged?.();
            sync(false);
          },
          isRevealed
        );

        addActionBtn('Fire ▶', () => {
          const selTok =
            runtime.selectedTokenId !== null
              ? tokens.find((t) => t.id === runtime.selectedTokenId) ?? null
              : tokens.find((t) => isPcToken(t)) ?? null;
          beginAutomationTestFireHide(a);
          triggerAutomationNow(a, selTok);
          callbacks.onAutomationsChanged?.();
          sync(false);
        });

        addActionBtn('↻ 45°', () => {
          const cur = getAutomationRotationRad(a.shape);
          setAutomationRotationRad(a.shape, cur + Math.PI / 4);
          syncAutomationsToServer();
          callbacks.onAutomationsChanged?.();
          sync(false);
        });

        if (a.fired || a.disarmed) {
          addActionBtn('Reset ↺', () => {
            a.fired = false;
            a.disarmed = false;
            a.spotted = false;
            a.enabled = true;
            for (let i = activeVfx.length - 1; i >= 0; i--) {
              if (activeVfx[i].automationId === a.id) {
                activeVfx.splice(i, 1);
              }
            }
            syncAutomationsToServer();
            callbacks.onAutomationsChanged?.();
            sync(false);
          });
        }

        addActionBtn('Edit', () => {
          callbacks.onEditAutomation?.(a);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-x';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', callbacks.onDelete);
        barWin.body.appendChild(delBtn);
      } else {
        const myTok =
          (runtime.selectedTokenId !== null
            ? tokens.find(
                (t) => t.id === runtime.selectedTokenId && canControlToken(t)
              )
            : undefined) ??
          tokens.find(
            (t) =>
              runtime.currentUser &&
              Array.isArray(t.controlledBy) &&
              t.controlledBy.includes(runtime.currentUser.id)
          ) ??
          tokens.find(
            (t) =>
              runtime.currentUser &&
              t.ownerId === runtime.currentUser.id &&
              isPcToken(t)
          ) ??
          tokens.find((t) => canControlToken(t)) ??
          null;
        addActionBtn('Interact ⚡', () => {
          triggerAutomationNow(a, myTok);
          sync(false);
        });
      }
    } else if (runtime.selectedMapObjectId !== null && isGm) {
      barWin.body.textContent = '';
      const obj = mapObjects.find((o) => o.id === runtime.selectedMapObjectId);
      if (!obj) {
        barWin.setOpen(false);
        return;
      }
      titleEl.textContent = `⠿ ${obj.name || 'Map Object'}`;
      setHeaderBadge(obj.mediaKind === 'video' ? 'Video' : 'Object');

      const nameIn = document.createElement('input');
      nameIn.type = 'text';
      nameIn.className = 'vtt-input';
      nameIn.value = obj.name || 'Map Object';
      nameIn.title = 'Rename placed object';
      nameIn.style.width = '120px';
      nameIn.style.padding = '4px 6px';
      nameIn.style.fontSize = '12px';
      const commitBarRename = () => {
        const next = nameIn.value.trim().slice(0, 64);
        if (!next) {
          nameIn.value = obj.name || 'Map Object';
          return;
        }
        if (next === obj.name) return;
        obj.name = next;
        titleEl.textContent = `⠿ ${obj.name}`;
        syncMapObjectsToServer();
        callbacks.onObjectsChanged?.();
      };
      nameIn.addEventListener('change', commitBarRename);
      nameIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commitBarRename();
          nameIn.blur();
        } else if (e.key === 'Escape') {
          nameIn.value = obj.name || 'Map Object';
          nameIn.blur();
        }
      });
      barWin.body.appendChild(nameIn);

      addActionBtn(
        obj.hidden ? 'Hidden' : 'Visible',
        () => {
          obj.hidden = !obj.hidden;
          syncMapObjectsToServer();
          callbacks.onObjectsChanged?.();
          sync(false);
          draw();
        },
        Boolean(obj.hidden)
      );

      addActionBtn(
        obj.locked ? 'Locked' : 'Unlocked',
        () => {
          obj.locked = !obj.locked;
          syncMapObjectsToServer();
          callbacks.onObjectsChanged?.();
          sync(false);
          draw();
        },
        Boolean(obj.locked)
      );

      addActionBtn('Front', () => {
        const idx = mapObjects.indexOf(obj);
        if (idx !== -1 && idx < mapObjects.length - 1) {
          mapObjects.splice(idx, 1);
          mapObjects.push(obj);
          syncMapObjectsToServer();
          callbacks.onObjectsChanged?.();
          draw();
        }
      });

      addActionBtn('Back', () => {
        const idx = mapObjects.indexOf(obj);
        if (idx > 0) {
          mapObjects.splice(idx, 1);
          mapObjects.unshift(obj);
          syncMapObjectsToServer();
          callbacks.onObjectsChanged?.();
          draw();
        }
      });

      addActionBtn('↻ 45°', () => {
        if (obj.locked) return;
        obj.rotation = (obj.rotation || 0) + Math.PI / 4;
        syncMapObjectsToServer();
        callbacks.onObjectsChanged?.();
        sync(false);
        draw();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', callbacks.onDelete);
      barWin.body.appendChild(delBtn);
    } else if (runtime.selectedTemplateId !== null) {
      barWin.body.textContent = '';
      const tpl = spellTemplates.find((t) => t.id === runtime.selectedTemplateId);
      if (!tpl) {
        barWin.setOpen(false);
        return;
      }
      const kindLabel =
        tpl.kind === 'cone'
          ? 'Cone'
          : tpl.kind === 'radius'
            ? 'Radius'
            : tpl.kind === 'cube'
              ? 'Cube'
              : 'Line';
      const hitTokens = getTokensInSpellTemplate(tpl, isTokenVisibleToPlayers);
      titleEl.textContent = `⠿ ${tpl.sizeFt} ft ${kindLabel}`;
      setHeaderBadge(
        hitTokens.length > 0 ? `${hitTokens.length} Hit` : 'AoE'
      );

      const syncTpl = () => {
        sendSyncAction({ action: 'templates:sync', templates: spellTemplates });
        sync(false);
        draw();
      };

      if (tpl.kind === 'cone' || tpl.kind === 'line') {
        addActionBtn('↺ 45°', () => {
          tpl.angleRad -= Math.PI / 4;
          syncTpl();
        });
        addActionBtn('↻ 45°', () => {
          tpl.angleRad += Math.PI / 4;
          syncTpl();
        });
      }

      addActionBtn('−5 ft', () => {
        tpl.sizeFt = Math.max(5, tpl.sizeFt - 5);
        runtime.aoeSizeFt = tpl.sizeFt;
        syncTpl();
      });
      addActionBtn('+5 ft', () => {
        tpl.sizeFt = Math.min(120, tpl.sizeFt + 5);
        runtime.aoeSizeFt = tpl.sizeFt;
        syncTpl();
      });

      const clipOn = tpl.clipWalls !== false;
      const clipBtn = addActionBtn(
        clipOn ? 'Burst' : 'Spread',
        () => {
          tpl.clipWalls = !clipOn;
          syncTpl();
        },
        clipOn
      );
      clipBtn.title = clipOn
        ? 'Burst / LoE: blocked by closed walls & doors (click for Spread)'
        : 'Spread: ignores walls & doors (click for Burst)';

      // Emanation: Attach / Detach to nearest token
      const attachedTok =
        tpl.attachedTokenId != null
          ? tokens.find((t) => t.id === tpl.attachedTokenId) ?? null
          : null;
      const attachBtn = addActionBtn(
        attachedTok ? `Pinned: ${attachedTok.label.slice(0, 10)}` : 'Attach',
        () => {
          if (attachedTok) {
            tpl.x = attachedTok.x;
            tpl.y = attachedTok.y;
            tpl.attachedTokenId = null;
            syncTpl();
            return;
          }
          const origin = resolveTemplateOrigin(tpl);
          let nearest: Token | null = null;
          let bestDist = grid.size * 4;
          for (const tok of tokens) {
            if (!isTokenVisibleToPlayers(tok)) continue;
            const d = Math.hypot(tok.x - origin.x, tok.y - origin.y);
            if (d < bestDist) {
              bestDist = d;
              nearest = tok;
            }
          }
          if (nearest) {
            tpl.attachedTokenId = nearest.id;
            syncTpl();
          }
        },
        Boolean(attachedTok)
      );
      attachBtn.title = attachedTok
        ? 'Click to detach aura from token'
        : 'Attach emanation to nearest visible token so it moves with them';

      // Duration stepper (auto-expires on Combat round advance)
      const durCycles: Array<number | null> = [null, 1, 3, 5, 10];
      const curDur =
        typeof tpl.roundsRemaining === 'number' && tpl.roundsRemaining > 0
          ? tpl.roundsRemaining
          : null;
      const durBtn = addActionBtn(
        curDur !== null ? `${curDur} rd` : '∞ rd',
        () => {
          const idx = durCycles.findIndex((v) => v === curDur);
          tpl.roundsRemaining = durCycles[(idx + 1) % durCycles.length];
          syncTpl();
        },
        curDur !== null
      );
      durBtn.title = 'Cycle round duration (auto-expires when Combat rounds advance)';

      // Opacity cycle
      const opLevels = [0.6, 1, 1.5];
      const curOp = tpl.opacity ?? 1;
      const opLabel = curOp < 0.8 ? 'Low α' : curOp > 1.2 ? 'High α' : 'Med α';
      const opBtn = addActionBtn(opLabel, () => {
        const idx = opLevels.findIndex((v) => Math.abs(v - curOp) < 0.15);
        tpl.opacity = opLevels[(idx + 1) % opLevels.length];
        syncTpl();
      });
      opBtn.title = 'Cycle template overlay opacity';

      // Elemental color swatches
      const elemColors: Array<[string, string]> = [
        ['#ef4444', 'Fire'],
        ['#f97316', 'Flame / Cone'],
        ['#38bdf8', 'Cold / Ice'],
        ['#22c55e', 'Acid / Nature'],
        ['#facc15', 'Electricity'],
        ['#a855f7', 'Force / Arcane'],
      ];
      const swatchWrap = document.createElement('div');
      swatchWrap.style.display = 'inline-flex';
      swatchWrap.style.alignItems = 'center';
      swatchWrap.style.gap = '3px';
      swatchWrap.style.padding = '0 2px';
      for (const [hex, label] of elemColors) {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'paint-swatch';
        sw.style.width = '16px';
        sw.style.height = '16px';
        sw.style.background = hex;
        sw.title = label;
        if ((tpl.color || '').toLowerCase() === hex) {
          sw.classList.add('active');
        }
        sw.addEventListener('click', () => {
          tpl.color = hex;
          syncTpl();
        });
        swatchWrap.appendChild(sw);
      }
      barWin.body.appendChild(swatchWrap);

      if (hitTokens.length > 0) {
        const announceBtn = addActionBtn('Announce', () => {
          const names = hitTokens.map((t) => t.label).join(', ');
          void api
            .sendChat(`${tpl.sizeFt} ft ${kindLabel} affects (${hitTokens.length}): ${names}`)
            .catch(() => {});
        });
        announceBtn.title = `Post affected targets to chat: ${hitTokens.map((t) => t.label).join(', ')}`;
      }

      const canDelete =
        isGm ||
        tpl.ownerId === null ||
        tpl.ownerId === runtime.currentUser?.id;
      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-x';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', callbacks.onDelete);
        barWin.body.appendChild(delBtn);
      }
    } else {
      if (barWin.state.pinned) {
        return;
      }
      resetManualMoveTracking();
      closeControlPopover();
      barWin.setOpen(false);
      return;
    }

    barWin.win.classList.toggle('empty-body', barWin.body.childElementCount === 0);
    barWin.win.style.width = 'auto';
    barWin.setOpen(true);

    const selInfo = getSelectedTargetScreenInfo();
    const selectionKey = selInfo?.key ?? null;
    const targetCenter = selInfo
      ? {
          x: (selInfo.targetRect.left + selInfo.targetRect.right) / 2,
          y: (selInfo.targetRect.top + selInfo.targetRect.bottom) / 2,
        }
      : null;

    if (selectionKey !== lastSelectionKey) {
      lastSelectionKey = selectionKey;
      lastTargetCenter = targetCenter;
      userMovedBar = false;
    } else if (targetCenter && lastTargetCenter) {
      const movedPx = Math.hypot(
        targetCenter.x - lastTargetCenter.x,
        targetCenter.y - lastTargetCenter.y
      );
      if (movedPx >= 4) {
        lastTargetCenter = targetCenter;
        userMovedBar = false;
      }
    }

    if (reposition && !barWin.state.pinned && !userMovedBar && selInfo) {
      // Measure natural unrotated bar dimensions unconstrained by prior edge coordinates
      barWin.win.style.left = '0px';
      barWin.win.style.top = '0px';
      const pos = computeBarScreenPos(selInfo);
      barWin.state.x = pos.x;
      barWin.state.y = pos.y;
    }
    barWin.render();
    barWin.win.style.width = 'auto';
  }

  barWin.setOpen(false);
  return { sync };
}
