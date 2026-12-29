import { api } from '../api';
import {
  applySceneData,
  flushDirtyBlobsNow,
  prefetchSceneMap,
  saveActiveSceneCamera,
} from '../persistence';
import { draw, isTokenVisibleToPlayers } from '../renderer';
import {
  campaignUsers,
  canControlToken,
  rulesConfig,
  runtime,
  tokens,
} from '../state';
import {
  formatTokenControlButtonLabel,
  renderTokenControlPicker,
} from './tokenControlPicker';
import { sendSyncAction } from '../sync';
import type {
  CharacterCategory,
  DiagonalRuleMode,
  Pf1eCharacter,
} from '../types';
import { createBlankCharacterPayload } from './characterSheet';
import { createAccordionSection } from './floatingWindow';
import { PAINT_PALETTE } from './paintWindow';

export interface MenuTabCallbacks {
  syncAllUI: () => void;
  onAuthChanged?: () => Promise<void>;
  onSceneRenamed?: (sceneId: number, name: string) => void;
}

export function setupChatTab(
  pane: HTMLDivElement,
  onArchived?: (archive: {
    id: number;
    ruleId: number;
    nodePath: string;
    title: string;
  }) => void
): () => Promise<void> {
  pane.textContent = '';
  pane.style.height = '100%';
  const wrapper = document.createElement('div');
  wrapper.className = 'chat-pane';

  const toolbarRow = document.createElement('div');
  toolbarRow.className = 'panel-row';
  toolbarRow.style.justifyContent = 'space-between';
  toolbarRow.style.alignItems = 'center';
  toolbarRow.style.padding = '0 2px';
  toolbarRow.style.flexShrink = '0';
  toolbarRow.style.gap = '6px';

  const statusEl = document.createElement('span');
  statusEl.className = 'vtt-status-text u-truncate';
  statusEl.style.fontSize = '11px';

  const actionBtns = document.createElement('div');
  actionBtns.className = 'panel-row';
  actionBtns.style.gap = '6px';
  actionBtns.style.flexShrink = '0';

  const archiveBtn = document.createElement('button');
  archiveBtn.type = 'button';
  archiveBtn.className = 'mini-btn';
  archiveBtn.style.padding = '4px 10px';
  archiveBtn.style.fontSize = '12px';
  archiveBtn.textContent = 'Archive';
  archiveBtn.title = 'Save chat log to Codex > Archive and clear chat';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'mini-btn';
  clearBtn.style.padding = '4px 10px';
  clearBtn.style.fontSize = '12px';
  clearBtn.textContent = 'Clear';
  clearBtn.title = 'Delete all chat messages';

  actionBtns.append(archiveBtn, clearBtn);
  toolbarRow.append(statusEl, actionBtns);

  const logEl = document.createElement('div');
  logEl.className = 'chat-log';

  const form = document.createElement('form');
  form.className = 'panel-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'vtt-input';
  input.placeholder = 'Message or /roll 1d20+5';

  const sendBtn = document.createElement('button');
  sendBtn.type = 'submit';
  sendBtn.className = 'mini-btn';
  sendBtn.textContent = 'Send';

  form.append(input, sendBtn);
  wrapper.append(toolbarRow, logEl, form);
  pane.appendChild(wrapper);

  let statusClearTimer: ReturnType<typeof setTimeout> | undefined;
  let hasMessages = false;
  let busy = false;

  function showStatus(msg: string, durationMs = 3000): void {
    clearTimeout(statusClearTimer);
    statusEl.textContent = msg;
    if (durationMs > 0) {
      statusClearTimer = setTimeout(() => {
        statusEl.textContent = '';
      }, durationMs);
    }
  }

  function syncActionButtons(): void {
    const isGm = runtime.currentUser?.role === 'gm';
    toolbarRow.style.display = isGm ? '' : 'none';
    archiveBtn.disabled = !isGm || !hasMessages || busy;
    clearBtn.disabled = !isGm || !hasMessages || busy;
  }

  async function refreshChat(): Promise<void> {
    if (!runtime.currentUser) {
      hasMessages = false;
      syncActionButtons();
      logEl.textContent = 'Sign in under Config to view campaign chat.';
      return;
    }
    try {
      const { messages } = await api.listChat();
      hasMessages = messages.length > 0;
      syncActionButtons();
      logEl.textContent = '';
      for (const msg of messages) {
        const entry = document.createElement('div');
        entry.className = 'chat-entry';

        const header = document.createElement('div');
        header.className = 'chat-entry-header';

        const sender = document.createElement('span');
        sender.className = 'chat-sender';
        sender.textContent = msg.senderName;

        const timeEl = document.createElement('span');
        timeEl.className = 'chat-time';
        timeEl.textContent = new Date(msg.createdAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });

        header.append(sender, timeEl);

        const text = document.createElement('div');
        text.className = 'chat-text';
        text.textContent = msg.message;

        entry.append(header, text);

        if (msg.rollResult) {
          const roll = document.createElement('div');
          roll.className = 'chat-roll';
          const arrowIdx = msg.rollResult.lastIndexOf(' -> ');
          if (arrowIdx !== -1) {
            const detail = msg.rollResult.slice(0, arrowIdx);
            const total = msg.rollResult.slice(arrowIdx + 4);
            const detailSpan = document.createElement('span');
            detailSpan.textContent = `${detail} = `;
            const totalSpan = document.createElement('span');
            totalSpan.className = 'chat-roll-total';
            totalSpan.textContent = total;
            roll.append(detailSpan, totalSpan);
          } else {
            roll.textContent = msg.rollResult;
          }
          entry.appendChild(roll);
        }

        logEl.appendChild(entry);
      }
      logEl.scrollTop = logEl.scrollHeight;
      requestAnimationFrame(() => {
        logEl.scrollTop = logEl.scrollHeight;
      });
    } catch {
      hasMessages = false;
      syncActionButtons();
      logEl.textContent = 'Sign in under Config to join campaign chat.';
    }
  }

  clearBtn.addEventListener('click', async () => {
    if (runtime.currentUser?.role !== 'gm' || busy || !hasMessages) return;
    busy = true;
    syncActionButtons();
    try {
      await api.clearChat();
      await refreshChat();
      showStatus('Chat cleared');
    } catch (err) {
      showStatus(
        err instanceof Error ? err.message : 'Could not clear chat'
      );
    } finally {
      busy = false;
      syncActionButtons();
    }
  });

  archiveBtn.addEventListener('click', async () => {
    if (runtime.currentUser?.role !== 'gm' || busy || !hasMessages) return;
    busy = true;
    syncActionButtons();
    try {
      const now = new Date();
      const localDate = now.toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
      const { archive } = await api.archiveChat({
        localDate,
        tzOffsetMinutes: now.getTimezoneOffset(),
      });
      await refreshChat();
      showStatus(`Archived: ${archive.title}`, 4000);
      onArchived?.(archive);
    } catch (err) {
      showStatus(
        err instanceof Error ? err.message : 'Could not archive chat'
      );
    } finally {
      busy = false;
      syncActionButtons();
    }
  });

  syncActionButtons();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try {
      await api.sendChat(text);
      await refreshChat();
    } catch (err) {
      console.warn('Chat send failed:', err);
    }
  });

  return refreshChat;
}

export function setupActorsTab(
  pane: HTMLDivElement,
  actorCallbacks?: {
    onOpenSheet: (char: Pf1eCharacter) => void;
    onAddCharacterToMap: (char: Pf1eCharacter) => Promise<void>;
    onPickBestiary?: (category: 'npc' | 'mob') => void;
  }
): { renderTokens: () => void; refreshCharacters: () => Promise<void> } {
  pane.textContent = '';

  const listSection = createAccordionSection(pane, 'Scene Tokens', true);
  const listEl = document.createElement('div');
  listEl.className = 'vtt-list';
  listSection.body.appendChild(listEl);
  listSection.section.style.display =
    runtime.currentUser?.role === 'gm' ? '' : 'none';

  const pcsAcc = createAccordionSection(pane, 'PCs', true, 'actors-pcs');
  const npcsAcc = createAccordionSection(pane, 'NPCs', true, 'actors-npcs');
  const mobsAcc = createAccordionSection(pane, 'Mobs', true, 'actors-mobs');

  const categorySections: Array<{
    cat: CharacterCategory;
    title: string;
    header: HTMLDivElement;
    body: HTMLDivElement;
  }> = [
    { cat: 'pc', title: 'New PC', header: pcsAcc.header, body: pcsAcc.body },
    { cat: 'npc', title: 'New NPC', header: npcsAcc.header, body: npcsAcc.body },
    { cat: 'mob', title: 'New Mob', header: mobsAcc.header, body: mobsAcc.body },
  ];

  const catLists = new Map<CharacterCategory, HTMLDivElement>();
  const catNewBtns = new Map<CharacterCategory, HTMLButtonElement>();

  for (const sec of categorySections) {
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'accordion-header-btn';
    addBtn.textContent = '+';
    addBtn.title = sec.title;
    addBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if ((sec.cat === 'mob' || sec.cat === 'npc') && actorCallbacks?.onPickBestiary) {
        actorCallbacks.onPickBestiary(sec.cat);
        return;
      }
      try {
        const payload = createBlankCharacterPayload(
          sec.cat,
          `New ${sec.cat.toUpperCase()}`
        );
        const { character } = await api.createCharacter(
          payload,
          sec.cat === 'mob' ? runtime.activeSceneId : undefined
        );
        await refreshCharacters();
        actorCallbacks?.onOpenSheet(character);
      } catch (err) {
        console.warn('Could not create character:', err);
      }
    });
    sec.header.appendChild(addBtn);

    const cList = document.createElement('div');
    cList.className = 'vtt-list';
    sec.body.appendChild(cList);
    catNewBtns.set(sec.cat, addBtn);
    catLists.set(sec.cat, cList);
  }

  function makeColorPickerButton(
    initialColor: string,
    canEdit: boolean,
    onPick: (hex: string) => void
  ): { btn: HTMLButtonElement; paletteBox: HTMLDivElement } {
    let current = initialColor || '#22c55e';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'paint-swatch';
    btn.style.width = '18px';
    btn.style.height = '18px';
    btn.style.flexShrink = '0';
    btn.style.background = current;
    btn.disabled = !canEdit;
    btn.title = canEdit ? 'Choose token color' : 'Only GM or owner can change color';
    if (!canEdit) btn.style.cursor = 'default';

    const paletteBox = document.createElement('div');
    paletteBox.className = 'paint-colors-box';
    paletteBox.style.display = 'none';
    paletteBox.style.marginTop = '4px';
    paletteBox.style.marginBottom = '2px';
    const paletteGrid = document.createElement('div');
    paletteGrid.className = 'paint-palette-grid';
    const swatches = new Map<string, HTMLButtonElement>();

    const syncSwatches = () => {
      const active = current.toLowerCase();
      btn.style.background = current;
      for (const [hex, sw] of swatches) {
        sw.classList.toggle('active', hex === active);
      }
    };

    for (const hex of PAINT_PALETTE) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'paint-swatch';
      sw.style.background = hex;
      sw.addEventListener('click', (e) => {
        e.stopPropagation();
        current = hex;
        paletteBox.style.display = 'none';
        syncSwatches();
        onPick(hex);
      });
      swatches.set(hex.toLowerCase(), sw);
      paletteGrid.appendChild(sw);
    }
    paletteBox.appendChild(paletteGrid);
    syncSwatches();

    if (canEdit) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        paletteBox.style.display =
          paletteBox.style.display === 'none' ? 'flex' : 'none';
      });
    }

    return { btn, paletteBox };
  }

  async function refreshCharacters(): Promise<void> {
    const isGm = runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin;
    const npcBtn = catNewBtns.get('npc');
    const mobBtn = catNewBtns.get('mob');
    if (npcBtn) npcBtn.style.display = isGm ? '' : 'none';
    if (mobBtn) mobBtn.style.display = isGm ? '' : 'none';

    if (!runtime.currentUser) {
      for (const cList of catLists.values()) {
        cList.textContent = 'Sign in to view characters.';
      }
      return;
    }

    try {
      const { characters } = await api.listCharacters(
        undefined,
        runtime.activeSceneId
      );
      for (const [cat, cList] of catLists) {
        cList.textContent = '';
        const filtered = characters.filter((c) => c.category === cat);
        if (filtered.length === 0) {
          continue;
        }
        for (const char of filtered) {
          const item = document.createElement('div');
          item.className = 'vtt-list-item';

          const canPlace = isGm || cat === 'pc';

          const left = document.createElement('div');
          left.className = 'panel-row';
          left.style.flex = '1';
          left.style.minWidth = '0';
          left.style.gap = '6px';

          const { btn: colorBtn, paletteBox } = makeColorPickerButton(
            char.tokenColor || '#22c55e',
            Boolean(canPlace),
            (hex) => {
              char.tokenColor = hex;
              void api.updateCharacter(char.id, { tokenColor: hex }).catch(() => {});
              for (const t of tokens) {
                if (t.characterId === char.id) {
                  t.color = hex;
                  sendSyncAction({ action: 'token:color', id: t.id, color: hex });
                }
              }
              renderTokens();
              draw();
            }
          );

          const lbl = document.createElement('span');
          lbl.className = 'u-truncate';
          const lvl = char.classes.reduce((s, c) => s + (c.level || 0), 0);
          const sub = char.cr ? `CR ${char.cr}` : `Lvl ${lvl}`;
          lbl.textContent = `${char.name} (${sub})`;
          lbl.title = lbl.textContent;

          left.append(colorBtn, lbl);

          const actions = document.createElement('div');
          actions.className = 'panel-row';
          actions.style.flexShrink = '0';
          actions.style.gap = '4px';

          const sheetBtn = document.createElement('button');
          sheetBtn.type = 'button';
          sheetBtn.className = 'mini-btn';
          sheetBtn.textContent = 'Sheet';
          sheetBtn.addEventListener('click', () => {
            actorCallbacks?.onOpenSheet(char);
          });
          actions.appendChild(sheetBtn);

          if (canPlace) {
            item.draggable = true;
            item.style.cursor = 'grab';
            item.title = 'Drag onto the map to place token';
            item.addEventListener('dragstart', (e: DragEvent) => {
              if (!e.dataTransfer) return;
              e.dataTransfer.effectAllowed = 'copy';
              e.dataTransfer.setData(
                'application/x-vtt-character',
                JSON.stringify(char)
              );
            });

            const addMapBtn = document.createElement('button');
            addMapBtn.type = 'button';
            addMapBtn.className = 'mini-btn';
            addMapBtn.textContent = 'Add';
            addMapBtn.title = 'Add token to map';
            addMapBtn.addEventListener('click', () => {
              void actorCallbacks?.onAddCharacterToMap(char);
            });
            actions.appendChild(addMapBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn-danger-x';
            delBtn.textContent = '✕';
            delBtn.title =
              cat === 'mob' ? 'Remove mob from this scene' : 'Delete character';
            delBtn.addEventListener('click', async () => {
              const verb = cat === 'mob' ? 'Remove mob' : 'Delete character';
              if (!window.confirm(`${verb} "${char.name}"?`)) return;
              await api
                .deleteCharacter(
                  char.id,
                  cat === 'mob' ? runtime.activeSceneId : undefined
                )
                .catch(() => {});
              await refreshCharacters();
            });
            actions.appendChild(delBtn);
          }

          item.append(left, actions);
          cList.append(item, paletteBox);
        }
      }
    } catch {
      for (const cList of catLists.values()) {
        cList.textContent = 'Could not load characters.';
      }
    }
  }

  function renderTokens(): void {
    const isGm = runtime.currentUser?.role === 'gm';
    listSection.section.style.display = isGm ? '' : 'none';
    listEl.textContent = '';
    if (!isGm) return;
    for (const token of tokens) {
      if (!isTokenVisibleToPlayers(token)) continue;
      const item = document.createElement('div');
      item.className = 'vtt-list-item';
      if (token.id === runtime.selectedTokenId) item.classList.add('active');

      const canControl = canControlToken(token);

      const left = document.createElement('div');
      left.className = 'panel-row';
      left.style.flex = '1';
      left.style.minWidth = '0';

      const { btn: colorBtn, paletteBox } = makeColorPickerButton(
        token.color,
        canControl,
        (hex) => {
          token.color = hex;
          sendSyncAction({ action: 'token:color', id: token.id, color: hex });
          draw();
        }
      );

      if (canControl) {
        const labelIn = document.createElement('input');
        labelIn.type = 'text';
        labelIn.className = 'pf-line-input';
        labelIn.value = token.label;
        labelIn.title = 'Click to rename token';
        labelIn.style.flex = '1';
        labelIn.style.minWidth = '0';
        const commitRename = () => {
          const next = labelIn.value.trim().slice(0, 32);
          if (!next) {
            labelIn.value = token.label;
            return;
          }
          if (next === token.label) return;
          token.label = next;
          sendSyncAction({ action: 'token:rename', id: token.id, label: next });
          draw();
        };
        labelIn.addEventListener('change', commitRename);
        labelIn.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            commitRename();
            labelIn.blur();
          }
        });
        left.append(colorBtn, labelIn);
      } else {
        const label = document.createElement('span');
        label.textContent = token.label;
        left.append(colorBtn, label);
      }

      const actions = document.createElement('div');
      actions.className = 'panel-row';

      const isGm =
        runtime.currentUser?.role === 'gm' ||
        Boolean(runtime.currentUser?.isAdmin);
      const controlBox = document.createElement('div');
      controlBox.className = 'token-control-inline';
      controlBox.style.display = 'none';

      if (isGm) {
        const ctrlBtn = document.createElement('button');
        ctrlBtn.type = 'button';
        ctrlBtn.className = 'mini-btn';
        if (Array.isArray(token.controlledBy)) ctrlBtn.classList.add('active');
        ctrlBtn.textContent = formatTokenControlButtonLabel(token);
        ctrlBtn.title = 'Assign player control of this token';
        ctrlBtn.addEventListener('click', () => {
          const opening = controlBox.style.display === 'none';
          controlBox.style.display = opening ? 'flex' : 'none';
          if (opening) {
            renderTokenControlPicker(controlBox, token, () => {
              ctrlBtn.textContent = formatTokenControlButtonLabel(token);
              ctrlBtn.classList.toggle('active', Array.isArray(token.controlledBy));
            });
          }
        });
        actions.appendChild(ctrlBtn);
      }

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'mini-btn';
      selectBtn.textContent = 'Select';
      selectBtn.addEventListener('click', () => {
        runtime.selectedTokenId = token.id;
        renderTokens();
        draw();
      });
      actions.appendChild(selectBtn);

      const canDelete = canControlToken(token);
      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'mini-btn';
        delBtn.textContent = '✕';
        delBtn.addEventListener('click', () => {
          sendSyncAction({ action: 'token:delete', id: token.id });
        });
        actions.appendChild(delBtn);
      }

      item.append(left, actions);
      listEl.append(item, paletteBox, controlBox);
    }
  }

  renderTokens();
  return { renderTokens, refreshCharacters };
}

export function setupScenesAccordion(
  scenePane: HTMLDivElement,
  callbacks: MenuTabCallbacks
): () => Promise<void> {
  const scenesAccordion = createAccordionSection(scenePane, 'Scenes', true);

  const createRow = document.createElement('div');
  createRow.className = 'panel-row';

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'vtt-input';
  nameInput.placeholder = 'New scene name...';

  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.className = 'mini-btn';
  createBtn.textContent = 'Create';

  createRow.append(nameInput, createBtn);

  const listEl = document.createElement('div');
  listEl.className = 'vtt-list';

  scenesAccordion.body.append(createRow, listEl);

  async function refreshScenes(): Promise<void> {
    const isGm = runtime.currentUser?.role === 'gm';
    createRow.style.display = isGm ? 'flex' : 'none';
    if (!runtime.currentUser) {
      listEl.textContent = 'Sign in under Config to view campaign scenes.';
      return;
    }

    try {
      const { scenes } = await api.listScenes();
      const sortedScenes = [...scenes].sort(
        (a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0)
      );
      listEl.textContent = '';
      for (const scene of sortedScenes) {
        const item = document.createElement('div');
        item.className = 'vtt-list-item';
        if (scene.id === runtime.activeSceneId || scene.isActive) {
          item.classList.add('active');
        }

        const title = document.createElement('span');
        title.className = 'u-truncate';
        title.textContent = scene.name;
        title.title = scene.name;

        const actions = document.createElement('div');
        actions.className = 'panel-row';
        actions.style.flexShrink = '0';
        actions.style.gap = '4px';

        if (isGm) {
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'mini-btn';
          editBtn.textContent = 'Edit';
          editBtn.addEventListener('click', () => {
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'vtt-input';
            input.style.flex = '1';
            input.style.minWidth = '0';
            input.style.padding = '3px 6px';
            input.value = scene.name;

            let committed = false;
            const commit = async () => {
              if (committed) return;
              committed = true;
              const nextName = input.value.trim();
              if (nextName && nextName !== scene.name) {
                await api.renameScene(scene.id, nextName).catch(() => {});
                if (scene.id === runtime.activeSceneId) {
                  runtime.activeSceneName = nextName;
                }
                callbacks.onSceneRenamed?.(scene.id, nextName);
              }
              await refreshScenes();
            };

            input.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                void commit();
              } else if (ev.key === 'Escape') {
                committed = true;
                void refreshScenes();
              }
            });
            input.addEventListener('blur', () => {
              void commit();
            });

            item.replaceChild(input, title);
            input.focus();
            input.select();
          });
          actions.appendChild(editBtn);
        }

        if (scene.id !== runtime.activeSceneId && isGm) {
          const loadBtn = document.createElement('button');
          loadBtn.type = 'button';
          loadBtn.className = 'mini-btn';
          loadBtn.textContent = 'Activate';
          loadBtn.addEventListener('pointerenter', () => {
            prefetchSceneMap(scene.id);
          });
          loadBtn.addEventListener('click', async () => {
            saveActiveSceneCamera();
            await flushDirtyBlobsNow();
            const { scene: full } = await api.activateScene(scene.id);
            await applySceneData(full, callbacks.syncAllUI);
            await refreshScenes();
          });
          actions.appendChild(loadBtn);
        } else if (scene.id === runtime.activeSceneId || scene.isActive) {
          const badge = document.createElement('span');
          badge.className = 'vtt-badge';
          badge.textContent = 'Active';
          actions.appendChild(badge);
        }

        if (!scene.isDefault && sortedScenes.length > 1 && isGm) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'mini-btn';
          delBtn.textContent = '✕';
          delBtn.addEventListener('click', async () => {
            if (!window.confirm(`Delete scene "${scene.name}"?`)) return;
            saveActiveSceneCamera();
            await flushDirtyBlobsNow();
            await api.deleteScene(scene.id);
            const { scene: active } = await api.getActiveScene();
            await applySceneData(active, callbacks.syncAllUI);
            await refreshScenes();
          });
          actions.appendChild(delBtn);
        }

        item.append(title, actions);
        listEl.appendChild(item);
      }
    } catch {
      listEl.textContent = 'Could not load scenes.';
    }
  }

  createBtn.addEventListener('click', async () => {
    const name = nameInput.value.trim() || `Scene ${Date.now()}`;
    nameInput.value = '';
    try {
      saveActiveSceneCamera();
      await flushDirtyBlobsNow();
      const { scene } = await api.createScene(name);
      await applySceneData(scene, callbacks.syncAllUI);
      await refreshScenes();
    } catch (err) {
      console.warn('Could not create scene:', err);
    }
  });

  return refreshScenes;
}

export function setupConfigTab(
  pane: HTMLDivElement,
  onRulesChanged: () => void,
  onReturnToLobby: () => Promise<void>,
  onSignOut: () => Promise<void>
): () => Promise<void> {
  pane.textContent = '';

  // --- Account & Session Section ---
  const accountSection = createAccordionSection(
    pane,
    'Session & Members',
    true
  );
  const accountContainer = document.createElement('div');
  accountContainer.className = 'vtt-list';
  accountSection.body.appendChild(accountContainer);

  // --- Rules Section ---
  const rulesSection = createAccordionSection(pane, 'Rules', true);

  const diagRow = document.createElement('div');
  diagRow.className = 'panel-row';
  const diagLabel = document.createElement('span');
  diagLabel.className = 'panel-label';
  diagLabel.textContent = 'Diagonals';
  const diagSelect = document.createElement('select');
  diagSelect.className = 'vtt-select';
  diagSelect.innerHTML = `
    <option value="5-10-5">Pathfinder (5/10/5)</option>
    <option value="1-1-1">5e / Grid (1-1-1)</option>
    <option value="euclidean">Euclidean</option>
  `;
  diagRow.append(diagLabel, diagSelect);

  const scaleRow = document.createElement('div');
  scaleRow.className = 'panel-row';
  const scaleLabel = document.createElement('span');
  scaleLabel.className = 'panel-label';
  scaleLabel.textContent = 'Feet / Square';
  const scaleInput = document.createElement('input');
  scaleInput.type = 'number';
  scaleInput.min = '1';
  scaleInput.max = '100';
  scaleInput.className = 'vtt-input';
  scaleInput.value = String(rulesConfig.feetPerSquare);
  scaleRow.append(scaleLabel, scaleInput);

  const doorRow = document.createElement('div');
  doorRow.className = 'panel-row';
  const doorLabel = document.createElement('span');
  doorLabel.className = 'panel-label';
  doorLabel.textContent = 'Player Doors';
  const doorBtn = document.createElement('button');
  doorBtn.type = 'button';
  doorBtn.className = 'mini-btn';
  doorRow.append(doorLabel, doorBtn);

  const customRulesList = document.createElement('div');
  customRulesList.className = 'vtt-list';

  const customRuleForm = document.createElement('form');
  customRuleForm.className = 'panel-row';
  const customRuleTitle = document.createElement('input');
  customRuleTitle.type = 'text';
  customRuleTitle.className = 'vtt-input';
  customRuleTitle.placeholder = 'Add house rule (GM)...';
  const customRuleAdd = document.createElement('button');
  customRuleAdd.type = 'submit';
  customRuleAdd.className = 'mini-btn';
  customRuleAdd.textContent = 'Add';
  customRuleForm.append(customRuleTitle, customRuleAdd);

  rulesSection.body.append(
    diagRow,
    scaleRow,
    doorRow,
    customRuleForm,
    customRulesList
  );

  function syncDoorBtn(): void {
    doorBtn.textContent = rulesConfig.allowPlayerDoors ? 'Allowed' : 'GM Only';
    doorBtn.classList.toggle('active', rulesConfig.allowPlayerDoors);
  }
  syncDoorBtn();

  diagSelect.addEventListener('change', async () => {
    rulesConfig.diagonalRule = diagSelect.value as DiagonalRuleMode;
    onRulesChanged();
    await api
      .saveRule('diagonal_rule', 'Diagonal Movement', 'movement', {
        mode: rulesConfig.diagonalRule,
      })
      .catch(() => {});
  });

  scaleInput.addEventListener('change', async () => {
    const val = Math.max(1, Math.min(100, Number(scaleInput.value) || 5));
    rulesConfig.feetPerSquare = val;
    scaleInput.value = String(val);
    onRulesChanged();
    await api
      .saveRule('feet_per_square', 'Grid Scale', 'movement', { feet: val })
      .catch(() => {});
  });

  doorBtn.addEventListener('click', async () => {
    if (runtime.currentUser?.role !== 'gm') return;
    rulesConfig.allowPlayerDoors = !rulesConfig.allowPlayerDoors;
    syncDoorBtn();
    await api
      .saveRule('allow_player_doors', 'Door Interaction', 'vision', {
        enabled: rulesConfig.allowPlayerDoors,
      })
      .catch(() => {});
  });

  async function renderAccount(): Promise<void> {
    accountContainer.textContent = '';
    const user = runtime.currentUser;
    if (!user) return;

    const row = document.createElement('div');
    row.className = 'vtt-list-item active';
    const info = document.createElement('span');
    info.textContent = `${user.displayName} (@${user.username})`;
    const right = document.createElement('div');
    right.className = 'panel-row';

    const badge = document.createElement('span');
    badge.className = 'vtt-badge';
    badge.textContent = user.role;

    const lobbyBtn = document.createElement('button');
    lobbyBtn.type = 'button';
    lobbyBtn.className = 'mini-btn';
    lobbyBtn.textContent = 'Lobby';
    lobbyBtn.addEventListener('click', () => {
      void onReturnToLobby();
    });

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'mini-btn';
    logoutBtn.textContent = 'Sign Out';
    logoutBtn.addEventListener('click', () => {
      void onSignOut();
    });

    right.append(badge, lobbyBtn, logoutBtn);
    row.append(info, right);
    accountContainer.appendChild(row);

    try {
      const { users } = await api.listUsers();
      campaignUsers.length = 0;
      campaignUsers.push(...users);
      for (const member of users) {
        const mRow = document.createElement('div');
        mRow.className = 'vtt-list-item';
        const mName = document.createElement('span');
        mName.textContent = `${member.displayName} [${member.role}]`;
        mRow.appendChild(mName);
        accountContainer.appendChild(mRow);
      }
    } catch {
      // Ignore if not in campaign yet
    }
  }

  async function refreshRules(): Promise<void> {
    const isGm = runtime.currentUser?.role === 'gm';
    diagSelect.disabled = !isGm;
    scaleInput.disabled = !isGm;
    doorBtn.disabled = !isGm;
    customRuleForm.style.display = isGm ? 'flex' : 'none';

    if (!runtime.currentUser) return;
    try {
      const { rules } = await api.listRules();
      customRulesList.textContent = '';
      for (const rule of rules) {
        if (rule.key === 'diagonal_rule') {
          const mode = rule.value.mode as DiagonalRuleMode | undefined;
          if (mode) {
            rulesConfig.diagonalRule = mode;
            diagSelect.value = mode;
          }
        } else if (rule.key === 'feet_per_square') {
          const feet = Number(rule.value.feet);
          if (feet > 0) {
            rulesConfig.feetPerSquare = feet;
            scaleInput.value = String(feet);
          }
        } else if (rule.key === 'allow_player_doors') {
          rulesConfig.allowPlayerDoors = Boolean(rule.value.enabled);
          syncDoorBtn();
        } else {
          const item = document.createElement('div');
          item.className = 'vtt-list-item';
          const text = document.createElement('span');
          text.textContent = `${rule.title}: ${String(rule.value.text ?? '')}`;
          item.appendChild(text);
          if (isGm) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'mini-btn';
            delBtn.textContent = '✕';
            delBtn.addEventListener('click', async () => {
              await api.deleteRule(rule.key);
              await refreshRules();
            });
            item.appendChild(delBtn);
          }
          customRulesList.appendChild(item);
        }
      }
      onRulesChanged();
    } catch {
      // Unauthenticated or offline
    }
  }

  customRuleForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = customRuleTitle.value.trim();
    if (!text) return;
    customRuleTitle.value = '';
    const key = `house_${Date.now()}`;
    await api
      .saveRule(key, 'House Rule', 'general', { text })
      .catch(() => {});
    await refreshRules();
  });

  return async () => {
    await renderAccount();
    await refreshRules();
  };
}
