import {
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
import { findTokenAt } from '../geometry';
import { getPaintObjectBounds, markPaintChanged } from '../paint/paintEngine';
import { draw, invalidateLosCache } from '../renderer';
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
  isPcToken,
  lights,
  paintObjects,
  rulesConfig,
  runtime,
  snapToGrid,
  tokens,
  walls,
} from '../state';
import { sendSyncAction } from '../sync';
import type { Pf1eSize, SceneAutomation, Token, WallSegment } from '../types';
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
  onEditAutomation?: (auto: SceneAutomation) => void;
  onOpenCharacterSheet?: (characterId: number) => void;
  onOpenAvatar?: (token: Token) => void;
}): ObjectBarController {
  const barWin = createFloatingWindow({
    title: 'Object',
    x: 200,
    y: 200,
    w: 'auto',
    h: 'auto',
    rotatable: false,
    collapsible: false,
    closable: false,
    defaultCollapsed: false,
    resizable: false,
  });
  barWin.win.classList.add('bar-layout', 'object-bar');

  const headerEl = barWin.win.querySelector('.floating-win-header') as HTMLElement;
  const titleEl = barWin.win.querySelector('.floating-win-title') as HTMLElement;
  const headerBadge = document.createElement('span');
  headerBadge.className = 'vtt-badge';
  const headerActions = headerEl.querySelector('.floating-win-actions');
  if (headerActions) {
    headerEl.insertBefore(headerBadge, headerActions);
  } else {
    headerEl.appendChild(headerBadge);
  }

  function addActionBtn(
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
    barWin.body.appendChild(btn);
    return btn;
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

  window.addEventListener('pointerdown', (e) => {
    if (!controlPopover) return;
    const target = e.target as Node | null;
    if (target && (controlPopover.contains(target) || barWin.win.contains(target))) {
      return;
    }
    closeControlPopover();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && controlPopover) {
      closeControlPopover();
    }
  });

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

  function computeBarScreenPos(): { x: number; y: number } | null {
    const barW = barWin.win.offsetWidth || 220;
    const barH = barWin.win.offsetHeight || 42;

    if (runtime.selectedTokenId !== null) {
      const t = tokens.find((tok) => tok.id === runtime.selectedTokenId);
      if (!t) return null;
      const r = t.size ?? getTokenRadius();
      const screenCenterX = t.x * camera.zoom + camera.x;
      const screenTopY = (t.y + r + grid.size) * camera.zoom + camera.y;
      return {
        x: Math.max(
          8,
          Math.min(window.innerWidth - barW - 8, Math.round(screenCenterX - barW / 2))
        ),
        y: Math.max(
          8,
          Math.min(window.innerHeight - barH - 8, Math.round(screenTopY))
        ),
      };
    }

    let worldRightX = 0;
    let worldCenterY = 0;

    if (runtime.selectedLightId !== null) {
      const l = lights.find((li) => li.id === runtime.selectedLightId);
      if (!l) return null;
      worldRightX = l.x + 18;
      worldCenterY = l.y;
    } else if (runtime.selectedWallId !== null) {
      const selectedWalls = getSelectedWalls();
      if (selectedWalls.length === 0) return null;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const w of selectedWalls) {
        const mid = getWallMidHandle(w);
        maxX = Math.max(maxX, w.x1, w.x2, mid.x);
        minY = Math.min(minY, w.y1, w.y2, mid.y);
        maxY = Math.max(maxY, w.y1, w.y2, mid.y);
      }
      worldRightX = maxX;
      worldCenterY = (minY + maxY) / 2;
    } else if (runtime.selectedPaintObjectId !== null) {
      const obj = paintObjects.find((o) => o.id === runtime.selectedPaintObjectId);
      if (!obj) return null;
      const b = getPaintObjectBounds(obj);
      worldRightX = b.x + b.w;
      worldCenterY = b.y + b.h / 2;
    } else if (runtime.selectedAutomationId !== null) {
      const a = automations.find((au) => au.id === runtime.selectedAutomationId);
      if (!a) return null;
      const origin = resolveAutomationOrigin(a.shape);
      const r = getAutomationRadiusPx(a.shape);
      worldRightX = origin.x + Math.min(r, grid.size * 1.5);
      worldCenterY = origin.y;
    } else {
      return null;
    }

    const sx = worldRightX * camera.zoom + camera.x + 36;
    const sy = worldCenterY * camera.zoom + camera.y - 22;
    return {
      x: Math.max(8, Math.min(window.innerWidth - barW - 8, Math.round(sx))),
      y: Math.max(8, Math.min(window.innerHeight - barH - 8, Math.round(sy))),
    };
  }

  function sync(reposition = true): void {
    const isGm =
      runtime.currentUser?.role === 'gm' || Boolean(runtime.currentUser?.isAdmin);
    barWin.body.textContent = '';

    if (
      controlPopoverTokenId !== null &&
      controlPopoverTokenId !== runtime.selectedTokenId
    ) {
      closeControlPopover();
    }

    if (runtime.selectedTokenId !== null) {
      const t = tokens.find((tok) => tok.id === runtime.selectedTokenId);
      if (!t) {
        closeControlPopover();
        barWin.setOpen(false);
        return;
      }
      titleEl.textContent = `⠿ ${t.label}`;
      setHeaderBadge('Token');

      if (t.characterId && canControlToken(t)) {
        addActionBtn(
          'Sheet',
          () => {
            callbacks.onOpenCharacterSheet?.(t.characterId!);
          },
          isCharacterSheetOpen(t.characterId)
        );
      }

      const attachedLights = lights.filter((l) => l.attachedTokenId === t.id);
      for (const l of attachedLights) {
        addActionBtn(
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
      }

      if (isGm && !isPcToken(t)) {
        addActionBtn(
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
        addActionBtn(
          formatTokenControlButtonLabel(t),
          (btn) => {
            toggleControlPopover(t, btn);
          },
          Array.isArray(t.controlledBy) || controlPopoverTokenId === t.id
        );
      }

      if (canControlToken(t)) {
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
          sync(true);
          draw();
        });
        barWin.body.appendChild(sizeSelect);

        addActionBtn(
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
        delBtn.addEventListener('click', callbacks.onDelete);
        barWin.body.appendChild(delBtn);
      }
    } else if (runtime.selectedLightId !== null) {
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
    } else {
      closeControlPopover();
      barWin.setOpen(false);
      return;
    }

    barWin.win.classList.toggle('empty-body', barWin.body.childElementCount === 0);
    barWin.win.style.width = 'auto';
    barWin.setOpen(true);
    if (reposition) {
      const pos = computeBarScreenPos();
      if (pos) {
        barWin.state.x = pos.x;
        barWin.state.y = pos.y;
      }
    }
    barWin.render();
    barWin.win.style.width = 'auto';
  }

  barWin.setOpen(false);
  return { sync };
}
