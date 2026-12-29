import { api } from '../api';
import { evaluateCombatTurnAutomations } from '../automations/automationEngine';
import { calculateCharacterStats } from '../pf1e/calc';
import { draw } from '../renderer';
import {
  camera,
  combatState,
  getTokenRadius,
  grid,
  runtime,
  spellTemplates,
  tokens,
} from '../state';
import { sendSyncAction } from '../sync';
import type { ChatMessage, Pf1eCharacter, Token } from '../types';
import { getOpenCharacter } from './characterSheet';

export interface CombatPanelController {
  syncUI: () => void;
  applySyncedCombat: () => void;
  handleChatMessage: (msg: ChatMessage) => void;
}

interface CombatEntry {
  key: string;
  baseName: string;
  tokenIds: number[];
  characterId: number | null;
  initText: string;
  sortReason: '' | 'tot' | 'feat' | 'dex' | 'coin';
  hp?: number | null;
  maxHp?: number | null;
  conditions?: string[];
}

const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;

function normalizeBaseName(label: string): string {
  return label
    .trim()
    .replace(/\s*(?:#\d+|\(\d+\)|\d+)$/, '')
    .trim()
    .toLowerCase();
}

export function populateCombatPanel(
  body: HTMLElement,
  callbacks: {
    onAnnounce: (text: string) => Promise<void>;
    onTurnTokenSelected?: () => void;
  }
): CombatPanelController {
  body.textContent = '';

  let groupSimilar = false;
  let centerOnTurn = true;
  let combatStarted = false;
  let round = 0;
  let activeKey: string | null = null;
  let entries: CombatEntry[] = [];
  const coinTieCache = new Map<string, number>();
  const charCache = new Map<number, Pf1eCharacter>();
  const seenChatIds = new Set<number>();

  const turnBanner = document.createElement('div');
  turnBanner.className = 'combat-turn-banner';
  turnBanner.setAttribute('aria-live', 'polite');
  document.body.appendChild(turnBanner);
  let bannerTimer: ReturnType<typeof setTimeout> | undefined;

  function showTurnBanner(text: string, tok?: Token): void {
    turnBanner.textContent = text;
    if (tok) {
      const r = tok.size ?? getTokenRadius();
      const bannerW = turnBanner.offsetWidth || 260;
      const bannerH = turnBanner.offsetHeight || 44;
      const sx = tok.x * camera.zoom + camera.x;
      const sy = (tok.y - r - grid.size) * camera.zoom + camera.y;
      const clampedX = Math.max(
        8 + bannerW / 2,
        Math.min(window.innerWidth - 8 - bannerW / 2, Math.round(sx))
      );
      const clampedY = Math.max(
        8 + bannerH,
        Math.min(window.innerHeight - 8, Math.round(sy))
      );
      turnBanner.style.left = `${clampedX}px`;
      turnBanner.style.top = `${clampedY}px`;
    } else {
      turnBanner.style.left = '50%';
      turnBanner.style.top = '50%';
    }
    turnBanner.classList.add('visible');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => {
      turnBanner.classList.remove('visible');
    }, 3500);
  }

  // 1. Top Controls Row: Round badge + Sort / Start / Next
  const topRow = document.createElement('div');
  topRow.className = 'panel-row';

  const roundBadge = document.createElement('span');
  roundBadge.className = 'vtt-badge';
  roundBadge.textContent = 'Round —';

  const btnGroup = document.createElement('div');
  btnGroup.className = 'combat-controls';

  const sortBtn = document.createElement('button');
  sortBtn.type = 'button';
  sortBtn.className = 'mini-btn';
  sortBtn.textContent = 'Sort';
  sortBtn.title = 'Sort initiative high to low';

  const startBtn = document.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'mini-btn';
  startBtn.textContent = 'Start';
  startBtn.title = 'Start combat at Round 1 with top initiative';

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'mini-btn';
  nextBtn.textContent = 'Next';
  nextBtn.title = 'Advance to next turn';

  btnGroup.append(sortBtn, startBtn, nextBtn);
  topRow.append(roundBadge, btnGroup);

  // 2. GM Only Toggles Row: Group Similar + Center on Turn
  const gmRow = document.createElement('div');
  gmRow.className = 'combat-toggles';

  const groupBtn = document.createElement('button');
  groupBtn.type = 'button';
  groupBtn.className = 'mini-btn';
  groupBtn.textContent = 'Group Similar';
  groupBtn.title = 'Group similar token types into one initiative entry';

  const centerBtn = document.createElement('button');
  centerBtn.type = 'button';
  centerBtn.className = 'mini-btn active';
  centerBtn.textContent = 'Center on Turn';
  centerBtn.title = "Center camera on the active token when it's their turn";

  gmRow.append(groupBtn, centerBtn);

  // 3. Status / Validation Line
  const statusEl = document.createElement('div');
  statusEl.className = 'vtt-status-text';
  statusEl.style.display = 'none';

  // 4. Initiative List
  const listEl = document.createElement('div');
  listEl.className = 'vtt-list';

  body.append(topRow, gmRow, statusEl, listEl);

  function setStatus(msg: string, isError = false): void {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
    statusEl.style.display = msg ? '' : 'none';
  }

  function getCoinTie(key: string): number {
    let v = coinTieCache.get(key);
    if (v === undefined) {
      v = Math.random();
      coinTieCache.set(key, v);
    }
    return v;
  }

  function getEntryChar(entry: CombatEntry): Pf1eCharacter | null {
    if (entry.characterId === null) return null;
    return getOpenCharacter(entry.characterId) ?? charCache.get(entry.characterId) ?? null;
  }

  async function refreshCharCache(): Promise<void> {
    if (!runtime.currentUser) return;
    try {
      const { characters } = await api.listCharacters();
      charCache.clear();
      for (const c of characters) {
        charCache.set(c.id, c);
      }
    } catch {
      // keep existing cache if offline
    }
  }

  function getTokenGroupMeta(token: Token): { key: string; baseName: string } {
    if (!groupSimilar) {
      return { key: `tok:${token.id}`, baseName: token.label };
    }
    const ch = token.characterId ? charCache.get(token.characterId) : undefined;
    if (token.characterId && ch && (ch.category === 'mob' || ch.category === 'npc')) {
      return { key: `char:${token.characterId}`, baseName: ch.name };
    }
    const norm = normalizeBaseName(token.label);
    const display =
      token.label
        .trim()
        .replace(/\s*(?:#\d+|\(\d+\)|\d+)$/, '')
        .trim() || token.label;
    return { key: `name:${norm}`, baseName: display };
  }

  function syncEntriesFromTokens(): void {
    const prevByKey = new Map<string, CombatEntry>();
    for (const e of entries) prevByKey.set(e.key, e);

    // Also preserve initiative values by tokenId when toggling Group Similar
    const prevByTokenId = new Map<number, string>();
    for (const e of entries) {
      for (const tid of e.tokenIds) {
        if (e.initText.trim() !== '') prevByTokenId.set(tid, e.initText);
      }
    }

    const grouped = new Map<string, CombatEntry>();
    for (const t of tokens) {
      const { key, baseName } = getTokenGroupMeta(t);
      let entry = grouped.get(key);
      if (!entry) {
        const existing = prevByKey.get(key);
        entry = {
          key,
          baseName,
          tokenIds: [t.id],
          characterId: t.characterId ?? null,
          initText: existing?.initText ?? prevByTokenId.get(t.id) ?? '',
          sortReason: existing?.sortReason ?? '',
        };
        grouped.set(key, entry);
      } else {
        entry.tokenIds.push(t.id);
        if (!entry.initText && prevByTokenId.has(t.id)) {
          entry.initText = prevByTokenId.get(t.id)!;
        }
      }
    }

    // Preserve existing order for surviving keys, append new tokens at the bottom
    const next: CombatEntry[] = [];
    const seen = new Set<string>();
    for (const prev of entries) {
      const rebuilt = grouped.get(prev.key);
      if (rebuilt) {
        next.push(rebuilt);
        seen.add(prev.key);
      }
    }
    for (const [key, entry] of grouped) {
      if (!seen.has(key)) next.push(entry);
    }
    const prevActiveIdx = activeKey
      ? entries.findIndex((e) => e.key === activeKey)
      : -1;
    entries = next;

    if (activeKey && !entries.some((e) => e.key === activeKey)) {
      if (entries.length === 0) {
        activeKey = null;
      } else {
        const nextIdx =
          prevActiveIdx >= 0 ? Math.min(prevActiveIdx, entries.length - 1) : 0;
        activeKey = entries[nextIdx].key;
      }
    }
  }

  function formatEntryLabel(entry: CombatEntry): string {
    return entry.tokenIds.length > 1
      ? `${entry.baseName} (×${entry.tokenIds.length})`
      : entry.baseName;
  }

  function renderList(invalidKeys?: Set<string>): void {
    roundBadge.textContent = combatStarted && round > 0 ? `Round ${round}` : 'Round —';
    listEl.textContent = '';

    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vtt-status-text';
      empty.textContent = 'No tokens on map.';
      listEl.appendChild(empty);
      return;
    }

    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item combat-row';
      if (combatStarted && entry.key === activeKey) {
        row.classList.add('active');
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'u-truncate';
      const metaBits: string[] = [];
      if (typeof entry.hp === 'number' && typeof entry.maxHp === 'number') {
        metaBits.push(`${entry.hp}/${entry.maxHp}`);
      } else if (typeof entry.hp === 'number') {
        metaBits.push(`HP ${entry.hp}`);
      }
      if (entry.conditions && entry.conditions.length > 0) {
        metaBits.push(entry.conditions.join(', '));
      }
      const baseLabel = formatEntryLabel(entry);
      nameEl.textContent =
        metaBits.length > 0 ? `${baseLabel} · ${metaBits.join(' · ')}` : baseLabel;
      nameEl.title = nameEl.textContent;

      const reasonEl = document.createElement('span');
      reasonEl.className = 'combat-reason';
      reasonEl.textContent = entry.sortReason ? `(${entry.sortReason})` : '';

      const initIn = document.createElement('input');
      initIn.type = 'text';
      initIn.inputMode = 'numeric';
      initIn.className = 'vtt-input combat-init-input';
      if (invalidKeys?.has(entry.key)) {
        initIn.classList.add('error');
      }
      initIn.value = entry.initText;
      initIn.placeholder = '—';
      initIn.title = 'Initiative result';
      initIn.addEventListener('input', () => {
        entry.initText = initIn.value;
        initIn.classList.remove('error');
        setStatus('');
      });

      row.append(nameEl, reasonEl, initIn);
      listEl.appendChild(row);
    }
  }

  function getEntryToken(entry: CombatEntry): Token | undefined {
    return tokens.find((t) => entry.tokenIds.includes(t.id));
  }

  function selectEntryToken(entry: CombatEntry): void {
    const tok = getEntryToken(entry);
    if (!tok) return;
    runtime.selectedTokenId = tok.id;
    runtime.selectedPaintObjectId = null;
    runtime.selectedWallId = null;
    runtime.selectedLightId = null;
    callbacks.onTurnTokenSelected?.();
    draw();
  }

  function centerCameraOnEntry(entry: CombatEntry): void {
    const isGm = runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin;
    if (!isGm || !centerOnTurn) return;
    const tok = getEntryToken(entry);
    if (!tok) return;
    camera.x = window.innerWidth / 2 - tok.x * camera.zoom;
    camera.y = window.innerHeight / 2 - tok.y * camera.zoom;
    draw();
  }

  async function announceTurn(entry: CombatEntry): Promise<void> {
    const label = formatEntryLabel(entry);
    const msg = `Round ${round} — ${label}'s turn!`;
    centerCameraOnEntry(entry);
    selectEntryToken(entry);
    showTurnBanner(msg, getEntryToken(entry));
    await callbacks.onAnnounce(msg);
  }

  function getTieMetrics(entry: CombatEntry) {
    const ch = getEntryChar(entry);
    const calc = ch ? calculateCharacterStats(ch) : null;
    return {
      initNum: Number(entry.initText.trim()),
      totalBonus: calc ? calc.initiative : 0,
      hasImpInit:
        ch && ch.feats.some((f) => /improved\s+initiative/i.test(f.name)) ? 1 : 0,
      dexScore: calc ? calc.abilities.dex.total : 0,
      coinTie: getCoinTie(entry.key),
    };
  }

  function comparePair(
    a: ReturnType<typeof getTieMetrics>,
    b: ReturnType<typeof getTieMetrics>
  ): { cmp: number; reason: 'tot' | 'feat' | 'dex' | 'coin' | '' } {
    if (b.initNum !== a.initNum) return { cmp: b.initNum - a.initNum, reason: '' };
    if (b.totalBonus !== a.totalBonus) {
      return { cmp: b.totalBonus - a.totalBonus, reason: 'tot' };
    }
    if (b.hasImpInit !== a.hasImpInit) {
      return { cmp: b.hasImpInit - a.hasImpInit, reason: 'feat' };
    }
    if (b.dexScore !== a.dexScore) {
      return { cmp: b.dexScore - a.dexScore, reason: 'dex' };
    }
    return { cmp: b.coinTie - a.coinTie, reason: 'coin' };
  }

  sortBtn.addEventListener('click', async () => {
    setStatus('');
    syncEntriesFromTokens();
    if (entries.length === 0) return;

    const invalidKeys = new Set<string>();
    for (const e of entries) {
      if (!NUMERIC_RE.test(e.initText.trim())) {
        invalidKeys.add(e.key);
      }
    }
    if (invalidKeys.size > 0) {
      setStatus('Non-numeric initiative value detected.', true);
      renderList(invalidKeys);
      return;
    }

    await refreshCharCache();
    const metrics = new Map(entries.map((e) => [e.key, getTieMetrics(e)]));

    entries.sort((a, b) => comparePair(metrics.get(a.key)!, metrics.get(b.key)!).cmp);

    for (const e of entries) e.sortReason = '';

    // Annotate tie-breaker reason in parens only where initiative numbers tied
    let i = 0;
    while (i < entries.length) {
      const score = metrics.get(entries[i].key)!.initNum;
      let j = i + 1;
      while (j < entries.length && metrics.get(entries[j].key)!.initNum === score) {
        j++;
      }
      if (j - i > 1) {
        for (let k = i; k < j - 1; k++) {
          const { reason } = comparePair(
            metrics.get(entries[k].key)!,
            metrics.get(entries[k + 1].key)!
          );
          if (reason) {
            entries[k].sortReason = reason;
          }
        }
      }
      i = j;
    }

    renderList();
  });

  startBtn.addEventListener('click', async () => {
    syncEntriesFromTokens();
    if (entries.length === 0) {
      setStatus('No tokens on map.', true);
      return;
    }
    setStatus('');
    combatStarted = true;
    round = 1;
    activeKey = entries[0].key;
    renderList();
    await announceTurn(entries[0]);
    const activeToks = entries[0].tokenIds
      .map((id) => tokens.find((t) => t.id === id))
      .filter((t): t is Token => Boolean(t));
    evaluateCombatTurnAutomations('round-start', activeToks);
    evaluateCombatTurnAutomations('turn-start', activeToks);
  });

  nextBtn.addEventListener('click', async () => {
    syncEntriesFromTokens();
    if (entries.length === 0) {
      setStatus('No tokens on map.', true);
      return;
    }
    setStatus('');
    if (!combatStarted || round <= 0) {
      combatStarted = true;
      round = 1;
      activeKey = entries[0].key;
      renderList();
      await announceTurn(entries[0]);
      const activeToks = entries[0].tokenIds
        .map((id) => tokens.find((t) => t.id === id))
        .filter((t): t is Token => Boolean(t));
      evaluateCombatTurnAutomations('round-start', activeToks);
      evaluateCombatTurnAutomations('turn-start', activeToks);
      return;
    }
    const curIdx = entries.findIndex((e) => e.key === activeKey);
    if (curIdx !== -1) {
      const prevToks = entries[curIdx].tokenIds
        .map((id) => tokens.find((t) => t.id === id))
        .filter((t): t is Token => Boolean(t));
      evaluateCombatTurnAutomations('turn-end', prevToks);
    }
    const nextIdx = curIdx === -1 ? 0 : (curIdx + 1) % entries.length;
    const wrappedRound = nextIdx === 0;
    if (wrappedRound) {
      round += 1;
    }
    activeKey = entries[nextIdx].key;
    renderList();
    await announceTurn(entries[nextIdx]);
    const nextToks = entries[nextIdx].tokenIds
      .map((id) => tokens.find((t) => t.id === id))
      .filter((t): t is Token => Boolean(t));
    if (wrappedRound) {
      let templatesChanged = false;
      for (let i = spellTemplates.length - 1; i >= 0; i--) {
        const tpl = spellTemplates[i];
        if (typeof tpl.roundsRemaining === 'number' && tpl.roundsRemaining > 0) {
          tpl.roundsRemaining -= 1;
          templatesChanged = true;
          if (tpl.roundsRemaining <= 0) {
            if (runtime.selectedTemplateId === tpl.id) {
              runtime.selectedTemplateId = null;
            }
            spellTemplates.splice(i, 1);
          }
        }
      }
      if (templatesChanged) {
        sendSyncAction({ action: 'templates:sync', templates: spellTemplates });
        draw();
      }
      evaluateCombatTurnAutomations('round-start', nextToks);
    }
    evaluateCombatTurnAutomations('turn-start', nextToks);
  });

  groupBtn.addEventListener('click', () => {
    groupSimilar = !groupSimilar;
    groupBtn.classList.toggle('active', groupSimilar);
    syncUI();
  });

  centerBtn.addEventListener('click', () => {
    centerOnTurn = !centerOnTurn;
    centerBtn.classList.toggle('active', centerOnTurn);
  });

  function handleChatMessage(msg: ChatMessage): void {
    if (seenChatIds.has(msg.id)) return;
    seenChatIds.add(msg.id);

    const turnMatch = msg.message.match(/^Round\s+\d+\s+—\s+(.+)'s turn!$/);
    if (turnMatch) {
      const rawName = turnMatch[1].replace(/\s*\(×\d+\)$/, '').trim().toLowerCase();
      const tok =
        tokens.find((t) => t.label.trim().toLowerCase() === rawName) ??
        tokens.find((t) => normalizeBaseName(t.label) === normalizeBaseName(rawName));
      showTurnBanner(msg.message, tok);
      return;
    }

    const suffix = ' · Initiative';
    if (!msg.senderName.endsWith(suffix) || !msg.rollResult) return;

    const arrowIdx = msg.rollResult.lastIndexOf(' -> ');
    if (arrowIdx === -1) return;
    const totalStr = msg.rollResult.slice(arrowIdx + 4).trim();
    if (!NUMERIC_RE.test(totalStr)) return;

    const rollerName = msg.senderName.slice(0, -suffix.length).trim().toLowerCase();
    const rollerBase = normalizeBaseName(rollerName);

    syncEntriesFromTokens();
    let updated = false;
    for (const entry of entries) {
      const ch = getEntryChar(entry);
      const entryName = entry.baseName.toLowerCase();
      const charName = ch?.name.trim().toLowerCase();
      const tokMatch = entry.tokenIds.some((tid) => {
        const tok = tokens.find((t) => t.id === tid);
        return tok ? tok.label.trim().toLowerCase() === rollerName : false;
      });
      if (
        tokMatch ||
        entryName === rollerName ||
        charName === rollerName ||
        (groupSimilar && normalizeBaseName(entryName) === rollerBase)
      ) {
        entry.initText = totalStr;
        entry.sortReason = '';
        updated = true;
      }
    }
    if (updated) {
      setStatus('');
      renderList();
    }
  }

  function applySyncedCombat(): void {
    const prevStarted = combatStarted;
    const prevRound = round;
    const prevActive = activeKey;

    if (combatState.entries.length > 0 || combatState.started) {
      combatStarted = combatState.started;
      round = combatState.round;
      activeKey = combatState.activeKey;
      entries = combatState.entries.map((e) => ({
        key: e.key,
        baseName: e.label,
        tokenIds: [...e.tokenIds],
        characterId: e.characterId ?? null,
        initText: e.init !== null && e.init !== undefined ? String(e.init) : '',
        sortReason: '',
        hp: e.hp ?? null,
        maxHp: e.maxHp ?? null,
        conditions: e.conditions ? [...e.conditions] : undefined,
      }));
      renderList();

      if (
        combatStarted &&
        activeKey &&
        (!prevStarted || prevRound !== round || prevActive !== activeKey)
      ) {
        const activeEntry = entries.find((e) => e.key === activeKey);
        if (activeEntry) {
          const msg = `Round ${round} — ${formatEntryLabel(activeEntry)}'s turn!`;
          showTurnBanner(msg, getEntryToken(activeEntry));
        }
      }
    } else if (prevStarted && !combatState.started) {
      combatStarted = false;
      round = 0;
      activeKey = null;
      syncEntriesFromTokens();
      renderList();
    }
  }

  function syncUI(): void {
    const isGm = Boolean(runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin);
    gmRow.style.display = isGm ? 'flex' : 'none';
    sortBtn.style.display = isGm ? '' : 'none';
    startBtn.style.display = isGm ? '' : 'none';
    nextBtn.style.display = isGm ? '' : 'none';
    groupBtn.classList.toggle('active', groupSimilar);
    centerBtn.classList.toggle('active', centerOnTurn);
    if (combatState.started || combatState.entries.length > 0) {
      applySyncedCombat();
      return;
    }
    syncEntriesFromTokens();
    renderList();
  }

  void refreshCharCache().then(() => {
    if (combatState.started || combatState.entries.length > 0) {
      applySyncedCombat();
    } else {
      syncEntriesFromTokens();
      renderList();
    }
  });
  syncUI();
  return { syncUI, applySyncedCombat, handleChatMessage };
}
