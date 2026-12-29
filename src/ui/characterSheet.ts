import { api } from '../api';
import {
  buildCodexSearchQueries,
  calculateCharacterStats,
  formatSigned,
  sortSpells,
  syncClassSkills,
} from '../pf1e/calc';
import { evaluateFlankingForAttack } from '../pf1e/flanking';
import { draw } from '../renderer';
import { canControlToken, grid, runtime, tokens, walls } from '../state';
import { sendSyncAction } from '../sync';
import type {
  AbilityKey,
  CharacterCategory,
  FloatingWindowInstance,
  Pf1eBonusType,
  Pf1eCharacter,
  Pf1eRuleToggles,
  Pf1eSize,
  Pf1eTypedMod,
} from '../types';
import { createFloatingWindow } from './floatingWindow';
import { openCharacterWizard } from './characterWizard';

export interface CharacterSheetCallbacks {
  onRoll: (label: string, expr: string) => Promise<void>;
  onPostText: (text: string) => Promise<void>;
  onInspectRule?: (ruleId: number) => void;
  onSearchCodex?: (
    query: string,
    opts?: { categories?: string[]; fallbackQuery?: string }
  ) => Promise<number | null>;
  onCharacterSaved?: (char: Pf1eCharacter) => void;
  onOpenChange?: () => void;
  getCharactersById?: () => Map<number, Pf1eCharacter>;
}

interface OpenSheetEntry {
  win: FloatingWindowInstance;
  char: Pf1eCharacter;
  tokenId?: number;
  setChar: (next: Pf1eCharacter) => void;
  renderAll: () => void;
}

const openSheets = new Map<number, OpenSheetEntry>();
let lastFocusedCharacterId: number | null = null;

export function getLastFocusedCharacterId(): number | null {
  return lastFocusedCharacterId;
}

export function getOpenCharacter(id: number): Pf1eCharacter | null {
  return openSheets.get(id)?.char ?? null;
}

export function isCharacterSheetOpen(id: number): boolean {
  const entry = openSheets.get(id);
  return Boolean(entry && entry.win.state.open);
}

export function closeCharacterSheet(id: number): boolean {
  const entry = openSheets.get(id);
  if (!entry) return false;
  const wasOpen = entry.win.state.open;
  entry.win.setOpen(false, true);
  entry.win.win.remove();
  openSheets.delete(id);
  return wasOpen;
}

export function closeAllCharacterSheets(): void {
  for (const id of Array.from(openSheets.keys())) {
    closeCharacterSheet(id);
  }
}

export function saveAndRefreshOpenCharacter(char: Pf1eCharacter): void {
  const entry = openSheets.get(char.id);
  if (entry) {
    entry.setChar(char);
    entry.renderAll();
  }
}

export function refreshAllOpenCharacterSheets(): void {
  const active = document.activeElement;
  for (const entry of openSheets.values()) {
    // Do not tear down the sheet DOM while the user is actively typing in an input inside it
    if (
      active &&
      entry.win.win.contains(active) &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT')
    ) {
      continue;
    }
    entry.renderAll();
  }
}

export function createBlankCharacterPayload(
  category: CharacterCategory,
  name: string
): Partial<Pf1eCharacter> {
  return {
    category,
    name: name.trim() || `New ${category.toUpperCase()}`,
    race: 'Human',
    alignment: 'N',
    size: 'Medium',
    classes: [
      {
        name: 'Fighter',
        level: 1,
        hd: 10,
        babProgression: 'full',
        fortGood: true,
        refGood: false,
        willGood: false,
      },
    ],
    tokenColor:
      category === 'pc'
        ? '#22c55e'
        : category === 'npc'
        ? '#4a90e2'
        : '#e05a47',
    tokenSize: 26,
    abilities: {
      base: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
      racial: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
      enhancement: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
      temp: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
      misc: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
    },
    hp: { max: 10, current: 10, nonlethal: 0, temp: 0 },
    speedFt: 30,
    initMisc: 0,
    saveMisc: { fort: 0, ref: 0, will: 0 },
    castingAbility: null,
    casterLevel: 0,
    senses: [],
    languages: 'Common',
    skills: [
      { name: 'Acrobatics', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Appraise', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Bluff', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Climb', ability: 'str', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Diplomacy', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Disable Device*', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Disguise', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Escape Artist', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Fly', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Handle Animal*', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Heal', ability: 'wis', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Intimidate', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (arcana)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (dungeoneering)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (engineering)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (geography)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (history)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (local)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (nature)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (nobility)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (planes)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Knowledge (religion)*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Linguistics*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Perception', ability: 'wis', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Perform', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Profession*', ability: 'wis', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Ride', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Sense Motive', ability: 'wis', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Sleight of Hand*', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Spellcraft*', ability: 'int', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Stealth', ability: 'dex', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Survival', ability: 'wis', ranks: 0, classSkill: false, miscMod: 0 },
      { name: 'Swim', ability: 'str', ranks: 0, classSkill: false, miscMod: 0, armorCheckPenaltyApplies: true },
      { name: 'Use Magic Device*', ability: 'cha', ranks: 0, classSkill: false, miscMod: 0 },
    ],
    attacks: [],
    acItems: [],
    feats: [],
    traits: [],
    racialAbilities: [],
    templateAbilities: [],
    factionAbilities: [],
    specialAbilities: [],
    spells: [],
    gear: [],
    notes: '',
  };
}

function canEditCharacter(char: Pf1eCharacter): boolean {
  const u = runtime.currentUser;
  if (!u) return false;
  if (u.isAdmin || u.role === 'gm') return true;
  if (char.ownerId === u.id) return true;
  return tokens.some((t) => t.characterId === char.id && canControlToken(t));
}

const ABIL_FULL_NAMES: Record<AbilityKey, string> = {
  str: 'Strength',
  dex: 'Dexterity',
  con: 'Constitution',
  int: 'Intelligence',
  wis: 'Wisdom',
  cha: 'Charisma',
};

function calcHeavyLoad(strTotal: number): number {
  const baseTable = [
    10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 115, 130, 150, 175, 200, 230, 260,
    300, 350, 400, 460, 520, 600, 700, 800, 920, 1040, 1200, 1400,
  ];
  if (strTotal <= 0) return 0;
  if (strTotal <= baseTable.length) return baseTable[strTotal - 1];
  let s = strTotal;
  let mult = 1;
  while (s > 29) {
    s -= 10;
    mult *= 4;
  }
  return baseTable[s - 1] * mult;
}

export function openCharacterSheet(
  initialChar: Pf1eCharacter,
  callbacks: CharacterSheetCallbacks,
  tokenId?: number
): void {
  const existing = openSheets.get(initialChar.id);
  if (existing) {
    existing.setChar(initialChar);
    if (tokenId !== undefined) existing.tokenId = tokenId;
    existing.win.setOpen(true);
    existing.renderAll();
    lastFocusedCharacterId = initialChar.id;
    callbacks.onOpenChange?.();
    return;
  }

  let char: Pf1eCharacter = structuredClone(initialChar);
  if (char.classes.length > 0 && !char.skills.some((s) => s.classSkill)) {
    syncClassSkills(char);
  }
  lastFocusedCharacterId = char.id;
  const offset = (openSheets.size % 5) * 24;
  const expandedSections = new Set<string>();

  const win = createFloatingWindow({
    title: char.name,
    x: 80 + offset,
    y: 60 + offset,
    w: 920,
    h: 640,
    tabs: ['Page 1', 'Page 2', 'Config'],
    resizable: true,
    rotatable: true,
    collapsible: true,
    dynamicExpand: true,
    closable: true,
    defaultCollapsed: false,
    storageKey: `sheet-${char.id}`,
    onClose: () => {
      win.win.remove();
      openSheets.delete(char.id);
      callbacks.onOpenChange?.();
    },
  });
  win.win.classList.add('char-sheet-win');
  win.setOpen(true);

  win.win.addEventListener('pointerdown', () => {
    lastFocusedCharacterId = char.id;
  });

  const headerEl = win.win.querySelector('.floating-win-header') as HTMLElement | null;
  const titleEl = win.win.querySelector('.floating-win-title') as HTMLElement;
  const headerActions = win.win.querySelector('.floating-win-actions');

  let headerHpInput: HTMLInputElement | null = null;
  const headerHpBtns: HTMLButtonElement[] = [];
  if (headerEl) {
    const hpStepper = document.createElement('div');
    hpStepper.className = 'char-sheet-hp-stepper';
    hpStepper.addEventListener('pointerdown', (e) => e.stopPropagation());

    const hpLbl = document.createElement('span');
    hpLbl.className = 'char-sheet-hp-lbl';
    hpLbl.textContent = 'HP';
    hpStepper.appendChild(hpLbl);

    const applyHpDelta = (delta: number) => {
      if (!canEditCharacter(char)) return;
      char.hp.current = (Number(char.hp.current) || 0) + delta;
      schedulePersist();
      renderAll();
    };

    const makeHpBtn = (label: string, delta: number) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dice-circle-btn char-sheet-hp-btn';
      btn.textContent = label;
      btn.title = `${delta > 0 ? 'Heal' : 'Damage'} ${Math.abs(delta)} HP`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applyHpDelta(delta);
      });
      headerHpBtns.push(btn);
      return btn;
    };

    const hpIn = document.createElement('input');
    hpIn.type = 'number';
    hpIn.className = 'dice-num-input char-sheet-hp-input';
    hpIn.setAttribute('aria-label', 'Current HP');
    hpIn.addEventListener('change', () => {
      if (!canEditCharacter(char)) return;
      char.hp.current = Number(hpIn.value) || 0;
      schedulePersist();
      renderAll();
    });
    hpIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        hpIn.blur();
      }
    });
    headerHpInput = hpIn;

    hpStepper.append(
      makeHpBtn('−5', -5),
      makeHpBtn('−1', -1),
      hpIn,
      makeHpBtn('+1', 1),
      makeHpBtn('+5', 5)
    );

    if (headerActions) {
      headerEl.insertBefore(hpStepper, headerActions);
    } else {
      headerEl.appendChild(hpStepper);
    }
  }
  if (headerActions) {
    if (canEditCharacter(char)) {
      const editWizBtn = document.createElement('button');
      editWizBtn.type = 'button';
      editWizBtn.className = 'floating-win-btn';
      editWizBtn.textContent = 'Edit Wizard';
      editWizBtn.title = 'Open Hero Lab-style Character Editor & Level-Up Wizard';
      editWizBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openCharacterWizard({
          mode: 'edit',
          initialChar: char,
          onSaved: (updated) => {
            if (updated.id === char.id) {
              char = structuredClone(updated);
              titleEl.textContent = `⠿ ${char.name}`;
              renderAll();
            } else {
              openCharacterSheet(updated, callbacks);
            }
            callbacks.onCharacterSaved?.(updated);
          },
        });
      });
      headerActions.insertBefore(editWizBtn, headerActions.firstChild);
    }

    const saveAsBtn = document.createElement('button');
    saveAsBtn.type = 'button';
    saveAsBtn.className = 'floating-win-btn';
    saveAsBtn.textContent = 'Save As';
    saveAsBtn.title = 'Save an independent copy of this character';
    saveAsBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nextName = window.prompt(
        'Save independent copy as:',
        `${char.name} (Copy)`
      );
      if (!nextName || !nextName.trim()) return;
      try {
        const { character: cloned } = await api.cloneCharacter(char.id, {
          name: nextName.trim(),
          category: char.category,
          campaignId: runtime.currentUser?.campaignId ?? null,
        });
        callbacks.onCharacterSaved?.(cloned);
        openCharacterSheet(cloned, callbacks);
      } catch (err) {
        console.warn('Save As failed:', err);
      }
    });
    headerActions.insertBefore(saveAsBtn, headerActions.firstChild);
  }
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  function ensureBio() {
    if (!char.bio) char.bio = {};
    if (!char.bio.money) char.bio.money = { cp: 0, sp: 0, gp: 0, pp: 0 };
    if (!char.bio.speeds) char.bio.speeds = {};
    return char.bio;
  }

  const BONUS_TYPES: Pf1eBonusType[] = [
    'untyped',
    'enhancement',
    'morale',
    'luck',
    'sacred',
    'profane',
    'dodge',
    'circumstance',
    'resistance',
    'insight',
    'competence',
    'natural',
    'deflection',
    'armor',
    'shield',
    'alchemical',
    'trait',
    'racial',
  ];

  function makeCardHeader(
    titleText: string,
    ...rightButtons: HTMLElement[]
  ): { hdr: HTMLDivElement; actions: HTMLDivElement } {
    const hdr = document.createElement('div');
    hdr.className = 'pf-card-hdr';
    const title = document.createElement('span');
    title.textContent = titleText;
    const actions = document.createElement('div');
    actions.className = 'pf-card-hdr-actions';
    if (rightButtons.length > 0) {
      actions.append(...rightButtons);
    }
    hdr.append(title, actions);
    return { hdr, actions };
  }

  function attachRuleExpander(
    card: HTMLElement,
    sectionKey: string,
    targets: Array<{ value: string; label: string }>,
    headerTarget?: HTMLElement
  ): void {
    const isOpen = expandedSections.has(sectionKey);
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'mini-btn mini-btn-xs';
    toggleBtn.title = 'Expand typed mods & notes';
    toggleBtn.textContent = isOpen ? '▴ Mods' : '⚙ Mods';
    toggleBtn.addEventListener('click', () => {
      if (expandedSections.has(sectionKey)) expandedSections.delete(sectionKey);
      else expandedSections.add(sectionKey);
      renderAll();
    });

    if (headerTarget) {
      headerTarget.appendChild(toggleBtn);
    } else {
      const bar = document.createElement('div');
      bar.className = 'pf-card-footer-bar';
      bar.appendChild(toggleBtn);
      card.appendChild(bar);
    }

    if (!isOpen) return;

    const drawer = document.createElement('div');
    drawer.className = 'pf-drawer';

    if (!char.typedMods) char.typedMods = [];
    if (!char.sectionNotes) char.sectionNotes = {};

    const targetValues = new Set(targets.map((t) => t.value));
    const matching = char.typedMods.filter((m) => targetValues.has(m.target));

    const topBar = document.createElement('div');
    topBar.className = 'panel-row';
    const lbl = document.createElement('span');
    lbl.className = 'pf-col-hdr';
    lbl.textContent = 'Typed Modifiers & Notes';
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'mini-btn mini-btn-xs';
    addBtn.textContent = '+ Mod';
    addBtn.disabled = !canEditCharacter(char) || targets.length === 0;
    addBtn.addEventListener('click', () => {
      const newMod: Pf1eTypedMod = {
        id: `mod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        target: targets[0].value,
        type: 'untyped',
        value: 0,
        note: '',
        enabled: true,
      };
      char.typedMods!.push(newMod);
      schedulePersist();
      renderAll();
    });
    topBar.append(lbl, addBtn);
    drawer.appendChild(topBar);

    for (const m of matching) {
      const row = document.createElement('div');
      row.className = 'pf-formula-row';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = m.enabled;
      chk.disabled = !canEditCharacter(char);
      chk.addEventListener('change', () => {
        m.enabled = chk.checked;
        schedulePersist();
        renderAll();
      });
      row.appendChild(chk);

      if (targets.length > 1) {
        const tSel = document.createElement('select');
        tSel.className = 'vtt-select vtt-select-xs';
        tSel.disabled = !canEditCharacter(char);
        for (const t of targets) {
          const opt = document.createElement('option');
          opt.value = t.value;
          opt.textContent = t.label;
          tSel.appendChild(opt);
        }
        tSel.value = m.target;
        tSel.addEventListener('change', () => {
          m.target = tSel.value;
          schedulePersist();
          renderAll();
        });
        row.appendChild(tSel);
      }

      const bSel = document.createElement('select');
      bSel.className = 'vtt-select vtt-select-xs';
      bSel.disabled = !canEditCharacter(char);
      for (const bt of BONUS_TYPES) {
        const opt = document.createElement('option');
        opt.value = bt;
        opt.textContent = bt;
        bSel.appendChild(opt);
      }
      bSel.value = m.type;
      bSel.addEventListener('change', () => {
        m.type = bSel.value as Pf1eBonusType;
        schedulePersist();
        renderAll();
      });

      const valIn = makeBoxNum(m.value, (n) => {
        m.value = n;
      });
      const noteIn = makeLineText(
        m.note ?? '',
        (v) => {
          m.note = v;
        },
        'Source / note...'
      );
      noteIn.style.flex = '1';
      noteIn.style.minWidth = '70px';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.typedMods = char.typedMods!.filter((x) => x.id !== m.id);
        schedulePersist();
        renderAll();
      });

      row.append(bSel, valIn, noteIn, delBtn);
      drawer.appendChild(row);
    }

    const secNoteIn = makeLineText(
      char.sectionNotes[sectionKey] ?? '',
      (v) => {
        char.sectionNotes![sectionKey] = v;
      },
      'Rule notes...'
    );
    drawer.appendChild(secNoteIn);
    card.appendChild(drawer);
  }

  let editVersion = 0;

  function schedulePersist(immediate = false): void {
    if (!canEditCharacter(char)) return;
    editVersion++;
    const versionAtSchedule = editVersion;
    clearTimeout(saveTimer);
    const run = async () => {
      try {
        const { character: saved } = await api.updateCharacter(char.id, char);
        if (versionAtSchedule === editVersion) {
          char = saved;
          const e = openSheets.get(char.id);
          if (e) e.char = saved;
        }
        callbacks.onCharacterSaved?.(saved);
      } catch (err) {
        console.warn('Could not save character:', err);
        titleEl.textContent = `⠿ ${char.name} (Save failed)`;
      }
    };
    if (immediate) {
      void run();
    } else {
      saveTimer = setTimeout(() => void run(), 400);
    }
  }

  function makeBoxNum(
    val: number,
    onChange: (n: number) => void,
    readOnly = false
  ): HTMLInputElement {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'pf-box-input';
    inp.value = String(val);
    inp.disabled = readOnly || !canEditCharacter(char);
    if (!readOnly) {
      inp.addEventListener('change', () => {
        onChange(Number(inp.value) || 0);
        schedulePersist();
        renderAll();
      });
    }
    return inp;
  }

  function makeLineText(
    val: string,
    onChange: (s: string) => void,
    placeholder = ''
  ): HTMLInputElement {
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'pf-line-input';
    inp.placeholder = placeholder;
    inp.value = val;
    inp.disabled = !canEditCharacter(char);
    inp.addEventListener('change', () => {
      onChange(inp.value);
      schedulePersist();
      renderAll();
    });
    return inp;
  }

  function makePill(
    main: string,
    sub?: string,
    onClick?: () => void
  ): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'pf-pill';
    el.textContent = main;
    if (sub) {
      const s = document.createElement('span');
      s.className = 'pf-pill-sub';
      s.textContent = sub;
      el.appendChild(s);
    }
    if (onClick) {
      el.classList.add('rollable');
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.title = `Roll ${main}`;
      el.addEventListener('click', onClick);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      });
    }
    return el;
  }

  function makeLabeledField(
    labelText: string,
    control: HTMLElement,
    flex = 1
  ): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'pf-field';
    wrap.style.flex = String(flex);
    const lbl = document.createElement('span');
    lbl.className = 'pf-field-label';
    lbl.textContent = labelText;
    wrap.append(control, lbl);
    return wrap;
  }

  function makeTerm(labelText: string, control: HTMLElement): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'pf-term';
    const lbl = document.createElement('span');
    lbl.className = 'pf-term-lbl';
    lbl.textContent = labelText;
    wrap.append(control, lbl);
    return wrap;
  }

  function renderPage1(): void {
    const tabPane = win.tabPanes['Page 1'];
    tabPane.textContent = '';
    const pane = document.createElement('div');
    pane.className = 'pf-sheet';
    tabPane.appendChild(pane);
    const calc = calculateCharacterStats(char);
    const bio = ensureBio();

    // 1. Header Banner (exact 3 rows from Paizo Page 1)
    const banner = document.createElement('div');
    banner.className = 'pf-banner';

    const logo = document.createElement('div');
    logo.className = 'pf-logo-block';
    if (char.avatarUrl) {
      const portrait = document.createElement('img');
      portrait.src = char.avatarUrl;
      portrait.alt = char.name;
      portrait.className = 'pf-portrait-img';
      logo.appendChild(portrait);
    }

    const metaGrid = document.createElement('div');
    metaGrid.className = 'pf-meta-grid';

    const metaRow1 = document.createElement('div');
    metaRow1.className = 'pf-meta-row';
    metaRow1.append(
      makeLabeledField(
        'Character Name',
        makeLineText(char.name, (v) => {
          const next = v.trim();
          if (!next) return;
          char.name = next;
          titleEl.textContent = `⠿ ${char.name}`;
          if (char.category !== 'mob') {
            for (const t of tokens) {
              if (t.characterId === char.id) {
                t.label = char.name.slice(0, 32);
                sendSyncAction({
                  action: 'token:rename',
                  id: t.id,
                  label: t.label,
                });
              }
            }
            draw();
          }
        }),
        2
      ),
      makeLabeledField(
        'Alignment',
        makeLineText(char.alignment, (v) => {
          char.alignment = v;
        }),
        0.7
      ),
      makeLabeledField(
        'Player',
        makeLineText(bio.player ?? '', (v) => {
          bio.player = v;
        }),
        1.2
      )
    );

    const lvlIn = makeLineText(
      char.classes.map((c) => `${c.name} ${c.level}`).join(' / '),
      () => {}
    );
    lvlIn.readOnly = true;

    const metaRow2 = document.createElement('div');
    metaRow2.className = 'pf-meta-row';
    metaRow2.append(
      makeLabeledField('Character Level', lvlIn, 1.8),
      makeLabeledField(
        'Deity',
        makeLineText(bio.deity ?? '', (v) => {
          bio.deity = v;
        }),
        1
      ),
      makeLabeledField(
        'Homeland',
        makeLineText(bio.homeland ?? '', (v) => {
          bio.homeland = v;
        }),
        1.1
      )
    );

    const sizeSel = document.createElement('select');
    sizeSel.className = 'pf-line-input';
    sizeSel.disabled = !canEditCharacter(char);
    for (const sz of [
      'Fine',
      'Diminutive',
      'Tiny',
      'Small',
      'Medium',
      'Large',
      'Huge',
      'Gargantuan',
      'Colossal',
    ] as Pf1eSize[]) {
      const o = document.createElement('option');
      o.value = sz;
      o.textContent = sz;
      sizeSel.appendChild(o);
    }
    sizeSel.value = char.size;
    sizeSel.addEventListener('change', () => {
      char.size = sizeSel.value as Pf1eSize;
      schedulePersist();
      renderAll();
    });

    const metaRow3 = document.createElement('div');
    metaRow3.className = 'pf-meta-row';
    metaRow3.append(
      makeLabeledField(
        'Race',
        makeLineText(char.race, (v) => {
          char.race = v;
        }),
        1.2
      ),
      makeLabeledField('Size', sizeSel, 0.8),
      makeLabeledField(
        'Gender',
        makeLineText(bio.gender ?? '', (v) => {
          bio.gender = v;
        }),
        0.7
      ),
      makeLabeledField(
        'Age',
        makeLineText(bio.age ?? '', (v) => {
          bio.age = v;
        }),
        0.5
      ),
      makeLabeledField(
        'Height',
        makeLineText(bio.height ?? '', (v) => {
          bio.height = v;
        }),
        0.6
      ),
      makeLabeledField(
        'Weight',
        makeLineText(bio.weight ?? '', (v) => {
          bio.weight = v;
        }),
        0.6
      ),
      makeLabeledField(
        'Hair',
        makeLineText(bio.hair ?? '', (v) => {
          bio.hair = v;
        }),
        0.6
      ),
      makeLabeledField(
        'Eyes',
        makeLineText(bio.eyes ?? '', (v) => {
          bio.eyes = v;
        }),
        0.6
      )
    );

    metaGrid.append(metaRow1, metaRow2, metaRow3);
    banner.append(logo, metaGrid);
    pane.appendChild(banner);

    // 2. Main Two-Column Split
    const twoCol = document.createElement('div');
    twoCol.className = 'pf-two-col';

    const leftCol = document.createElement('div');
    leftCol.className = 'pf-col';

    const rightCol = document.createElement('div');
    rightCol.className = 'pf-col';

    // --- LEFT: Abilities + HP/DR/Initiative ---
    const abilHpGrid = document.createElement('div');
    abilHpGrid.className = 'pf-abil-hp-grid';

    const abilCard = document.createElement('div');
    abilCard.className = 'pf-card pf-abil-card';
    const { hdr: abilHdr, actions: abilHdrActions } =
      makeCardHeader('Ability Scores');
    abilCard.appendChild(abilHdr);

    const abilTable = document.createElement('div');
    abilTable.className = 'pf-abil-table';
    for (const h of [
      'ABILITY NAME',
      'ABILITY SCORE',
      'ABILITY MOD',
      'TEMP ADJ.',
      'TEMP MOD',
    ]) {
      const hdr = document.createElement('div');
      hdr.className = 'pf-col-hdr';
      hdr.textContent = h;
      abilTable.appendChild(hdr);
    }

    for (const k of ['str', 'dex', 'con', 'int', 'wis', 'cha'] as AbilityKey[]) {
      const rollAbil = () => {
        void callbacks.onRoll(
          `${char.name} · ${k.toUpperCase()}`,
          `1d20 ${formatSigned(calc.abilities[k].mod)}`
        );
      };
      const pill = makePill(k.toUpperCase(), ABIL_FULL_NAMES[k], rollAbil);
      const baseIn = makeBoxNum(char.abilities.base[k], (n) => {
        char.abilities.base[k] = n;
      });
      const baseMod = Math.floor(
        ((char.abilities.base[k] +
          char.abilities.racial[k] +
          char.abilities.enhancement[k] +
          char.abilities.misc[k]) -
          10) /
          2
      );
      const baseModBox = document.createElement('div');
      baseModBox.className = 'pf-static-box';
      baseModBox.textContent = formatSigned(baseMod);

      const tempIn = makeBoxNum(char.abilities.temp[k], (n) => {
        char.abilities.temp[k] = n;
      });

      const totModBox = document.createElement('div');
      totModBox.className = 'pf-static-box';
      totModBox.textContent = formatSigned(calc.abilities[k].mod);
      totModBox.title = `Total ${calc.abilities[k].total}`;

      abilTable.append(pill, baseIn, baseModBox, tempIn, totModBox);
    }
    abilCard.appendChild(abilTable);
    attachRuleExpander(
      abilCard,
      'abilities',
      [
        { value: 'str', label: 'STR' },
        { value: 'dex', label: 'DEX' },
        { value: 'con', label: 'CON' },
        { value: 'int', label: 'INT' },
        { value: 'wis', label: 'WIS' },
        { value: 'cha', label: 'CHA' },
      ],
      abilHdrActions
    );

    // HP / DR / Wounds / Nonlethal / Initiative
    const hpInitCol = document.createElement('div');
    hpInitCol.className = 'pf-hp-init-col';

    const hpCard = document.createElement('div');
    hpCard.className = 'pf-card pf-hp-card';
    const { hdr: hpHdr, actions: hpHdrActions } = makeCardHeader('Hit Points');
    hpCard.appendChild(hpHdr);
    const hpTopRow = document.createElement('div');
    hpTopRow.className = 'pf-hp-top-grid';
    hpTopRow.append(
      makePill('HP', 'Hit Points'),
      makeTerm(
        'Total',
        makeBoxNum(char.hp.max, (n) => {
          char.hp.max = n;
        })
      ),
      makeTerm(
        'Current',
        makeBoxNum(char.hp.current, (n) => {
          char.hp.current = n;
        })
      )
    );

    const drRaw = (bio.dr ?? '').trim();
    const drMatch = drRaw.match(/^(\d+)\s*\/\s*(.*)$/);
    let drAmount = drMatch ? Number(drMatch[1]) || 0 : Number(drRaw) || 0;
    let drType = drMatch ? drMatch[2].trim() : '';

    const drWrap = document.createElement('div');
    drWrap.style.display = 'flex';
    drWrap.style.alignItems = 'center';
    drWrap.style.gap = '6px';
    const drNumIn = makeBoxNum(drAmount, (n) => {
      drAmount = Math.max(0, n);
      bio.dr = drAmount > 0 ? `${drAmount}/${drType || '-'}` : '';
    });
    const drSlash = document.createElement('span');
    drSlash.textContent = '/';
    drSlash.style.color = 'var(--text-muted)';
    drSlash.style.fontWeight = '700';
    const drTypeSel = document.createElement('select');
    drTypeSel.className = 'vtt-select';
    drTypeSel.style.flex = '1';
    drTypeSel.style.height = '24px';
    drTypeSel.style.padding = '1px 4px';
    drTypeSel.style.fontSize = '11px';
    drTypeSel.disabled = !canEditCharacter(char);
    const drTypes = [
      '',
      '-',
      'magic',
      'cold iron',
      'silver',
      'adamantine',
      'good',
      'evil',
      'law',
      'chaos',
      'bludgeoning',
      'piercing',
      'slashing',
      'epic',
    ];
    if (drType && !drTypes.includes(drType)) drTypes.push(drType);
    for (const t of drTypes) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t === '' ? '—' : t === '-' ? '- (Untyped)' : t;
      drTypeSel.appendChild(opt);
    }
    drTypeSel.value = drType;
    drTypeSel.addEventListener('change', () => {
      drType = drTypeSel.value;
      bio.dr = drAmount > 0 ? `${drAmount}/${drType || '-'}` : '';
      schedulePersist();
      renderAll();
    });
    drWrap.append(drNumIn, drSlash, drTypeSel);

    const hpDrRow = document.createElement('div');
    hpDrRow.className = 'pf-formula-row';
    hpDrRow.appendChild(makeLabeledField('DR (Damage Reduction)', drWrap, 1));
    hpCard.append(hpTopRow, hpDrRow);
    attachRuleExpander(
      hpCard,
      'hp',
      [{ value: 'hp', label: 'HP' }],
      hpHdrActions
    );

    const initCard = document.createElement('div');
    initCard.className = 'pf-card';
    const { hdr: initHdr, actions: initHdrActions } =
      makeCardHeader('Initiative');
    initCard.appendChild(initHdr);
    const makeLbl = (text: string) => {
      const s = document.createElement('span');
      s.className = 'pf-term-lbl';
      s.textContent = text;
      return s;
    };
    const makeOp = (text: string) => {
      const s = document.createElement('span');
      s.className = 'pf-ac-op';
      s.textContent = text;
      return s;
    };
    const initGrid = document.createElement('div');
    initGrid.className = 'pf-init-grid';
    const rollInit = () => {
      void callbacks.onRoll(
        `${char.name} · Initiative`,
        `1d20 ${formatSigned(calc.initiative)}`
      );
    };
    const initBtn = document.createElement('button');
    initBtn.type = 'button';
    initBtn.className = 'pf-roll-box';
    initBtn.textContent = formatSigned(calc.initiative);
    initBtn.addEventListener('click', rollInit);
    initGrid.append(
      makeLbl(''),
      makeLbl('Total'),
      makeLbl(''),
      makeLbl('Dex'),
      makeLbl(''),
      makeLbl('Misc'),
      makePill('INIT', 'Modifier', rollInit),
      initBtn,
      makeOp('='),
      makeBoxNum(calc.abilities.dex.mod, () => {}, true),
      makeOp('+'),
      makeBoxNum(char.initMisc, (n) => {
        char.initMisc = n;
      })
    );
    initCard.appendChild(initGrid);
    attachRuleExpander(
      initCard,
      'init',
      [{ value: 'init', label: 'Initiative' }],
      initHdrActions
    );

    hpInitCol.append(hpCard, initCard);
    abilHpGrid.append(abilCard, hpInitCol);
    leftCol.appendChild(abilHpGrid);

    // --- AC / Touch / Flat-Footed (labels, values, values) ---
    const acCard = document.createElement('div');
    acCard.className = 'pf-card';
    const { hdr: acHdr, actions: acHdrActions } =
      makeCardHeader('Armor Class');
    acCard.appendChild(acHdr);
    const acGrid = document.createElement('div');
    acGrid.className = 'pf-ac-grid';

    // Row 1: Labels
    acGrid.append(
      makeLbl(''),
      makeLbl('Total'),
      makeLbl(''),
      makeLbl('Armor'),
      makeLbl('Shield'),
      makeLbl('Dex'),
      makeLbl('Size'),
      makeLbl('Natural'),
      makeLbl('Deflect'),
      makeLbl('Misc')
    );

    // Row 2: Values
    acGrid.append(
      makePill('AC', 'Armor Class'),
      makeBoxNum(calc.ac.total, () => {}, true),
      makeOp('= 10 +'),
      makeBoxNum(calc.ac.armor, () => {}, true),
      makeBoxNum(calc.ac.shield, () => {}, true),
      makeBoxNum(calc.ac.dex, () => {}, true),
      makeBoxNum(calc.ac.size, () => {}, true),
      makeBoxNum(calc.ac.natural, () => {}, true),
      makeBoxNum(calc.ac.deflection, () => {}, true),
      makeBoxNum(calc.ac.misc, () => {}, true)
    );

    // Row 3: Values (Touch & Flat-Footed)
    const touchPill = makePill('TOUCH', 'Armor Class');
    const ffPill = makePill('FLAT-FOOTED', 'Armor Class');
    ffPill.style.gridColumn = '4 / 6';
    ffPill.style.justifySelf = 'end';
    const touchSp1 = document.createElement('span');
    const ffBox = makeBoxNum(calc.ac.flatFooted, () => {}, true);
    const tailEmpty1 = document.createElement('span');
    tailEmpty1.style.gridColumn = '7 / 11';
    acGrid.append(
      touchPill,
      makeBoxNum(calc.ac.touch, () => {}, true),
      touchSp1,
      ffPill,
      ffBox,
      tailEmpty1
    );

    acCard.appendChild(acGrid);
    attachRuleExpander(
      acCard,
      'ac',
      [
        { value: 'ac', label: 'AC (Misc)' },
        { value: 'armor', label: 'Armor' },
        { value: 'shield', label: 'Shield' },
        { value: 'natural', label: 'Natural' },
        { value: 'deflection', label: 'Deflection' },
        { value: 'dodge', label: 'Dodge' },
        { value: 'touch', label: 'Touch AC' },
        { value: 'flatFooted', label: 'Flat-Footed AC' },
      ],
      acHdrActions
    );
    leftCol.appendChild(acCard);

    // --- Saving Throws + Combat side-by-side ---
    const savesCombatGrid = document.createElement('div');
    savesCombatGrid.className = 'pf-saves-combat-grid';

    const savesCard = document.createElement('div');
    savesCard.className = 'pf-card';
    const { hdr: savesHdr, actions: savesHdrActions } =
      makeCardHeader('Saves');
    savesCard.appendChild(savesHdr);
    const savesGrid = document.createElement('div');
    savesGrid.className = 'pf-saves-grid';
    savesGrid.append(
      makeLbl('Save'),
      makeLbl('Tot'),
      makeLbl(''),
      makeLbl('Base'),
      makeLbl(''),
      makeLbl('Abil'),
      makeLbl(''),
      makeLbl('Misc')
    );
    const saveDefs: Array<['fort' | 'ref' | 'will', string, string, string, number, number, number]> = [
      ['fort', 'FORT', 'FORTITUDE', 'Con', calc.saves.fort, calc.saves.baseFort, calc.abilities.con.mod],
      ['ref', 'REF', 'REFLEX', 'Dex', calc.saves.ref, calc.saves.baseRef, calc.abilities.dex.mod],
      ['will', 'WILL', 'WILL', 'Wis', calc.saves.will, calc.saves.baseWill, calc.abilities.wis.mod],
    ];
    for (const [sKey, sShort, sLabel, sSub, sTotal, sBase, sAbil] of saveDefs) {
      const rollSave = () => {
        void callbacks.onRoll(
          `${char.name} · ${sLabel}`,
          `1d20 ${formatSigned(sTotal)}`
        );
      };
      const totBox = document.createElement('div');
      totBox.className = 'pf-static-box';
      totBox.textContent = formatSigned(sTotal);
      const pill = makePill(sShort, sSub, rollSave);
      pill.title = `Roll ${sLabel} (1d20 ${formatSigned(sTotal)})`;
      savesGrid.append(
        pill,
        totBox,
        makeOp('='),
        makeBoxNum(sBase, () => {}, true),
        makeOp('+'),
        makeBoxNum(sAbil, () => {}, true),
        makeOp('+'),
        makeBoxNum(char.saveMisc[sKey], (n) => {
          char.saveMisc[sKey] = n;
        })
      );
    }
    savesCard.appendChild(savesGrid);
    attachRuleExpander(
      savesCard,
      'saves',
      [
        { value: 'fort', label: 'Fortitude' },
        { value: 'ref', label: 'Reflex' },
        { value: 'will', label: 'Will' },
      ],
      savesHdrActions
    );

    // --- BAB / Spell Resistance / CMB / CMD ---
    const combCard = document.createElement('div');
    combCard.className = 'pf-card';
    const { hdr: combHdr, actions: combHdrActions } =
      makeCardHeader('Combat');
    combCard.appendChild(combHdr);
    const babRow = document.createElement('div');
    babRow.className = 'pf-bab-row';
    const babVal = makeLineText(
      calc.iterativeBab.map(formatSigned).join('/'),
      () => {}
    );
    babVal.readOnly = true;
    babVal.style.width = '58px';
    babVal.style.textAlign = 'center';
    const srIn = makeBoxNum(bio.sr ?? 0, (n) => {
      bio.sr = n;
    });
    srIn.style.width = '34px';
    const babPill = makePill('BAB');
    babPill.title = 'Base Attack Bonus';
    const srPill = makePill('SR');
    srPill.title = 'Spell Resistance';
    const babGroup = document.createElement('div');
    babGroup.className = 'pf-bab-group';
    babGroup.append(babPill, babVal);
    const srGroup = document.createElement('div');
    srGroup.className = 'pf-bab-group';
    srGroup.append(srPill, srIn);
    babRow.append(babGroup, srGroup);

    const combatGrid = document.createElement('div');
    combatGrid.className = 'pf-combat-grid';
    combatGrid.append(
      makeLbl(''),
      makeLbl('Tot'),
      makeLbl(''),
      makeLbl('BAB'),
      makeLbl(''),
      makeLbl('Str'),
      makeLbl(''),
      makeLbl('Dex'),
      makeLbl(''),
      makeLbl('Sz'),
      makeLbl('')
    );

    const rollCmb = () => {
      void callbacks.onRoll(
        `${char.name} · CMB`,
        `1d20 ${formatSigned(calc.cmb)}`
      );
    };
    const cmbBtn = document.createElement('button');
    cmbBtn.type = 'button';
    cmbBtn.className = 'pf-roll-box';
    cmbBtn.textContent = formatSigned(calc.cmb);
    cmbBtn.addEventListener('click', rollCmb);
    combatGrid.append(
      makePill('CMB', undefined, rollCmb),
      cmbBtn,
      makeOp('='),
      makeBoxNum(calc.bab, () => {}, true),
      makeOp('+'),
      makeBoxNum(calc.abilities.str.mod, () => {}, true),
      makeOp(''),
      makeOp('—'),
      makeOp('+'),
      makeBoxNum(-calc.ac.size, () => {}, true),
      makeOp('')
    );

    combatGrid.append(
      makePill('CMD'),
      makeBoxNum(calc.cmd, () => {}, true),
      makeOp('='),
      makeBoxNum(calc.bab, () => {}, true),
      makeOp('+'),
      makeBoxNum(calc.abilities.str.mod, () => {}, true),
      makeOp('+'),
      makeBoxNum(calc.abilities.dex.mod, () => {}, true),
      makeOp('+'),
      makeBoxNum(-calc.ac.size, () => {}, true),
      makeOp('+10')
    );

    combCard.append(babRow, combatGrid);
    attachRuleExpander(
      combCard,
      'combat',
      [
        { value: 'cmb', label: 'CMB' },
        { value: 'cmd', label: 'CMD' },
        { value: 'attack', label: 'All Attacks' },
        { value: 'damage', label: 'All Damage' },
      ],
      combHdrActions
    );
    savesCombatGrid.append(savesCard, combCard);
    leftCol.appendChild(savesCombatGrid);

    // --- Weapons (2-row Paizo weapon blocks) ---
    const weapCard = document.createElement('div');
    weapCard.className = 'pf-card';
    const weapHdr = document.createElement('div');
    weapHdr.className = 'pf-card-hdr';
    const weapTitle = document.createElement('span');
    weapTitle.textContent = 'Weapons';
    const addAtkBtn = document.createElement('button');
    addAtkBtn.type = 'button';
    addAtkBtn.className = 'mini-btn';
    addAtkBtn.style.padding = '2px 8px';
    addAtkBtn.textContent = '+ Weapon';
    addAtkBtn.disabled = !canEditCharacter(char);
    addAtkBtn.addEventListener('click', () => {
      char.attacks.push({
        id: `atk-${Date.now()}`,
        name: 'Longsword',
        kind: 'melee',
        attackAbility: 'str',
        damageAbility: 'str',
        damageDice: '1d8',
        critRange: 19,
        critMult: 2,
        damageType: 'S',
        range: '—',
        ammunition: '—',
        enhancement: 0,
      });
      schedulePersist();
      renderAll();
    });
    weapHdr.append(weapTitle, addAtkBtn);
    weapCard.appendChild(weapHdr);

    const charMap = callbacks.getCharactersById?.() ?? new Map<number, Pf1eCharacter>();
    charMap.set(char.id, char);
    const sheetEntry = openSheets.get(char.id);
    const preferredTokenId = sheetEntry?.tokenId;
    const selectedTok =
      runtime.selectedTokenId !== null
        ? tokens.find((t) => t.id === runtime.selectedTokenId && t.characterId === char.id)
        : undefined;
    const boundTok =
      preferredTokenId !== undefined
        ? tokens.find((t) => t.id === preferredTokenId && t.characterId === char.id)
        : undefined;
    const activeToken =
      selectedTok ??
      boundTok ??
      tokens.find((t) => t.characterId === char.id);

    for (const atk of calc.attacks) {
      const flank = evaluateFlankingForAttack(
        activeToken,
        char,
        atk.entry,
        tokens,
        charMap,
        walls,
        grid.size
      );
      const wCard = document.createElement('div');
      wCard.className = 'pf-weapon-card';

      const wHdr = document.createElement('div');
      wHdr.className = 'pf-weapon-hdr';
      const flankHdrTag = flank.isFlanking
        ? ` <span class="vtt-badge" style="padding:0 4px;font-size:8px;margin-left:4px;">+${flank.attackBonus} Flank${flank.sneakAttackDice ? ` · +${flank.sneakAttackDice}` : ''}</span>`
        : flank.negatedReason
        ? ` <span class="vtt-status-text" style="font-size:8px;margin-left:4px;">(Flank negated: ${flank.negatedReason})</span>`
        : '';
      wHdr.innerHTML =
        `<span>Weapon${flankHdrTag}</span><span>Attack Bonus</span><span>Critical</span><span></span>`;

      const wBody = document.createElement('div');
      wBody.className = 'pf-weapon-body';

      const nIn = makeLineText(atk.entry.name, (v) => {
        atk.entry.name = v;
      });
      const atkBtn = document.createElement('button');
      atkBtn.type = 'button';
      atkBtn.className = 'pf-roll-box';
      atkBtn.style.width = 'auto';
      atkBtn.style.minWidth = '40px';
      atkBtn.style.padding = '2px 6px';
      atkBtn.textContent = flank.isFlanking
        ? atk.iteratives.map((b) => formatSigned(b + flank.attackBonus)).join('/')
        : atk.iterativeLabel;
      if (flank.isFlanking) {
        atkBtn.title = `Includes +${flank.attackBonus} Flanking vs ${flank.targetName} (with ${flank.allyNames.join(', ')})`;
      } else if (flank.negatedReason) {
        atkBtn.title = `Flanking negated: ${flank.negatedReason}`;
      }
      const activeModNames = (atk.entry.mods ?? [])
        .filter((m) => m.enabled)
        .map((m) => m.name);
      if (flank.isFlanking) {
        activeModNames.push(`+${flank.attackBonus} Flanking`);
      }
      const modSuffix =
        activeModNames.length > 0 ? ` [${activeModNames.join(', ')}]` : '';
      const extraDmgTypes = (atk.entry.mods ?? [])
        .filter((m) => m.enabled && m.damageType)
        .map((m) => m.damageType!.trim());
      if (flank.isFlanking) {
        for (const dt of flank.extraDamageTypes) {
          if (!extraDmgTypes.includes(dt)) extraDmgTypes.push(dt);
        }
      }
      const fullDmgType = [atk.entry.damageType, ...extraDmgTypes]
        .filter(Boolean)
        .join(' + ');

      const effectiveAtkExpr = flank.isFlanking
        ? `${atk.attackRollExpr} + ${flank.attackBonus}`
        : atk.attackRollExpr;
      const effectiveDmgExpr =
        flank.isFlanking && flank.sneakAttackDice
          ? `${atk.damageRollExpr} + ${flank.sneakAttackDice}`
          : atk.damageRollExpr;
      const dmgModSuffix =
        flank.isFlanking && flank.notes.length > 0
          ? ` [${flank.notes.join(', ')} (Flanking)]`
          : '';

      atkBtn.addEventListener('click', () => {
        void callbacks.onRoll(
          `${char.name} · ${atk.entry.name}${modSuffix}`,
          effectiveAtkExpr
        );
      });

      const critLbl = document.createElement('span');
      critLbl.textContent =
        atk.entry.critRange < 20
          ? `${atk.entry.critRange}–20/×${atk.entry.critMult}`
          : `×${atk.entry.critMult}`;
      critLbl.style.textAlign = 'center';

      const wBtns = document.createElement('div');
      wBtns.style.display = 'flex';
      wBtns.style.gap = '2px';
      wBtns.style.alignItems = 'center';

      const fullRollBtn = document.createElement('button');
      fullRollBtn.type = 'button';
      fullRollBtn.className = 'mini-btn';
      fullRollBtn.style.padding = '2px 5px';
      fullRollBtn.title = 'Roll Attack + Damage';
      fullRollBtn.textContent = '⚔';
      fullRollBtn.addEventListener('click', () => {
        void callbacks
          .onRoll(
            `${char.name} · ${atk.entry.name}${modSuffix}`,
            effectiveAtkExpr
          )
          .then(() =>
            callbacks.onRoll(
              `${char.name} · ${atk.entry.name} Damage (${fullDmgType || 'untyped'})${dmgModSuffix}`,
              effectiveDmgExpr
            )
          );
      });

      const wExpKey = `weapon:${atk.entry.id}`;
      const wExpOpen = expandedSections.has(wExpKey);
      const wExpBtn = document.createElement('button');
      wExpBtn.type = 'button';
      wExpBtn.className = 'mini-btn';
      wExpBtn.style.padding = '2px 5px';
      wExpBtn.title = 'Customize weapon, Smite, Sneak Attack, Rage, notes';
      wExpBtn.textContent = wExpOpen ? '▴' : '⚙';
      wExpBtn.addEventListener('click', () => {
        if (expandedSections.has(wExpKey)) expandedSections.delete(wExpKey);
        else expandedSections.add(wExpKey);
        renderAll();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.attacks = char.attacks.filter((a) => a.id !== atk.entry.id);
        schedulePersist();
        renderAll();
      });
      wBtns.append(fullRollBtn, wExpBtn, delBtn);
      wBody.append(nIn, atkBtn, critLbl, wBtns);

      const wSubHdr = document.createElement('div');
      wSubHdr.className = 'pf-weapon-subhdr';
      wSubHdr.innerHTML =
        '<span>Type</span><span>Range</span><span>Ammunition</span><span>Damage</span>';

      const wSubBody = document.createElement('div');
      wSubBody.className = 'pf-weapon-subbody';
      const typeIn = makeLineText(atk.entry.damageType, (v) => {
        atk.entry.damageType = v;
      });
      const rangeIn = makeLineText(atk.entry.range ?? '—', (v) => {
        atk.entry.range = v;
      });
      const ammoIn = makeLineText(atk.entry.ammunition ?? '—', (v) => {
        atk.entry.ammunition = v;
      });
      const dmgWrap = document.createElement('div');
      dmgWrap.style.display = 'flex';
      dmgWrap.style.gap = '3px';
      const dmgIn = makeLineText(atk.entry.damageDice, (v) => {
        atk.entry.damageDice = v;
      });
      dmgIn.style.flex = '1';
      const dmgBtn = document.createElement('button');
      dmgBtn.type = 'button';
      dmgBtn.className = 'pf-roll-box';
      dmgBtn.textContent = 'Roll';
      dmgBtn.title = effectiveDmgExpr;
      dmgBtn.addEventListener('click', () => {
        void callbacks.onRoll(
          `${char.name} · ${atk.entry.name} Damage (${fullDmgType || 'untyped'})${dmgModSuffix}`,
          effectiveDmgExpr
        );
      });
      dmgWrap.append(dmgIn, dmgBtn);
      wSubBody.append(typeIn, rangeIn, ammoIn, dmgWrap);

      wCard.append(wHdr, wBody, wSubHdr, wSubBody);

      if (wExpOpen) {
        const wDrawer = document.createElement('div');
        wDrawer.className = 'pf-drawer';

        const propRow = document.createElement('div');
        propRow.className = 'pf-formula-row';

        const makeAbilSel = (
          val: AbilityKey | null,
          allowNone: boolean,
          onChange: (v: AbilityKey | null) => void
        ) => {
          const sel = document.createElement('select');
          sel.className = 'vtt-select vtt-select-xs';
          sel.disabled = !canEditCharacter(char);
          if (allowNone) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = 'None';
            sel.appendChild(opt);
          }
          for (const k of ['str', 'dex', 'con', 'int', 'wis', 'cha'] as AbilityKey[]) {
            const opt = document.createElement('option');
            opt.value = k;
            opt.textContent = k.toUpperCase();
            sel.appendChild(opt);
          }
          sel.value = val ?? '';
          sel.addEventListener('change', () => {
            onChange((sel.value || null) as AbilityKey | null);
            schedulePersist();
            renderAll();
          });
          return sel;
        };

        const twoHLbl = document.createElement('label');
        twoHLbl.style.display = 'inline-flex';
        twoHLbl.style.alignItems = 'center';
        twoHLbl.style.gap = '3px';
        twoHLbl.style.fontSize = '10px';
        const twoHChk = document.createElement('input');
        twoHChk.type = 'checkbox';
        twoHChk.checked = Boolean(atk.entry.twoHanded);
        twoHChk.disabled = !canEditCharacter(char);
        twoHChk.addEventListener('change', () => {
          atk.entry.twoHanded = twoHChk.checked;
          schedulePersist();
          renderAll();
        });
        twoHLbl.append(twoHChk, document.createTextNode('2H (1.5×)'));

        propRow.append(
          makeTerm(
            'Atk Stat',
            makeAbilSel(atk.entry.attackAbility, false, (v) => {
              atk.entry.attackAbility = v ?? 'str';
            })
          ),
          makeTerm(
            'Dmg Stat',
            makeAbilSel(atk.entry.damageAbility, true, (v) => {
              atk.entry.damageAbility = v;
            })
          ),
          makeTerm(
            'Enh',
            makeBoxNum(atk.entry.enhancement, (n) => {
              atk.entry.enhancement = n;
            })
          ),
          makeTerm(
            'Crit Min',
            makeBoxNum(atk.entry.critRange, (n) => {
              atk.entry.critRange = Math.max(15, Math.min(20, n));
            })
          ),
          makeTerm(
            'Crit ×',
            makeBoxNum(atk.entry.critMult, (n) => {
              atk.entry.critMult = Math.max(2, Math.min(5, n));
            })
          ),
          twoHLbl
        );
        wDrawer.appendChild(propRow);

        const modBar = document.createElement('div');
        modBar.style.display = 'flex';
        modBar.style.gap = '3px';
        modBar.style.flexWrap = 'wrap';
        modBar.style.alignItems = 'center';
        const modLbl = document.createElement('span');
        modLbl.className = 'pf-col-hdr';
        modLbl.textContent = 'Mods:';
        modBar.appendChild(modLbl);

        if (!atk.entry.mods) atk.entry.mods = [];
        const presets: Array<[string, number, string, string]> = [
          ['Smite', 3, '+4', ''],
          ['Sneak Atk', 0, '2d6', 'precision'],
          ['Rage', 2, '+2', ''],
          ['Power Atk', -1, '+2', ''],
          ['Custom', 0, '', ''],
        ];
        for (const [pName, pAtk, pDmg, pType] of presets) {
          const pBtn = document.createElement('button');
          pBtn.type = 'button';
          pBtn.className = 'mini-btn mini-btn-xs';
          pBtn.textContent = `+ ${pName}`;
          pBtn.disabled = !canEditCharacter(char);
          pBtn.addEventListener('click', () => {
            atk.entry.mods!.push({
              id: `wmod-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              name: pName,
              enabled: true,
              attackMod: pAtk,
              damageMod: pDmg,
              damageType: pType,
            });
            schedulePersist();
            renderAll();
          });
          modBar.appendChild(pBtn);
        }
        wDrawer.appendChild(modBar);

        for (const wm of atk.entry.mods) {
          const mRow = document.createElement('div');
          mRow.style.display = 'flex';
          mRow.style.gap = '3px';
          mRow.style.alignItems = 'center';
          const enChk = document.createElement('input');
          enChk.type = 'checkbox';
          enChk.checked = wm.enabled;
          enChk.disabled = !canEditCharacter(char);
          enChk.addEventListener('change', () => {
            wm.enabled = enChk.checked;
            schedulePersist();
            renderAll();
          });
          const mName = makeLineText(wm.name, (v) => {
            wm.name = v;
          });
          mName.style.flex = '1';
          const mAtk = makeBoxNum(wm.attackMod ?? 0, (n) => {
            wm.attackMod = n;
          });
          mAtk.title = 'Attack Bonus';
          const mDmg = makeLineText(
            wm.damageMod ?? '',
            (v) => {
              wm.damageMod = v;
            },
            '+2 / 2d6'
          );
          mDmg.style.width = '58px';
          mDmg.title = 'Damage Bonus or Dice (e.g. 2d6 or +4)';
          const mType = makeLineText(
            wm.damageType ?? '',
            (v) => {
              wm.damageType = v;
            },
            'type'
          );
          mType.style.width = '56px';
          const mDel = document.createElement('button');
          mDel.type = 'button';
          mDel.className = 'btn-danger-x';
          mDel.textContent = '✕';
          mDel.disabled = !canEditCharacter(char);
          mDel.addEventListener('click', () => {
            atk.entry.mods = atk.entry.mods!.filter((x) => x.id !== wm.id);
            schedulePersist();
            renderAll();
          });
          mRow.append(enChk, mName, mAtk, mDmg, mType, mDel);
          wDrawer.appendChild(mRow);
        }

        const wNote = makeLineText(
          atk.entry.notes ?? '',
          (v) => {
            atk.entry.notes = v;
          },
          'Weapon notes / special properties...'
        );
        wDrawer.appendChild(wNote);
        wCard.appendChild(wDrawer);
      }

      weapCard.appendChild(wCard);
    }
    leftCol.appendChild(weapCard);

    // --- RIGHT COLUMN: Speed (Land/Fly/Swim/Climb/Burrow) ---
    const moveCard = document.createElement('div');
    moveCard.className = 'pf-card';
    const { hdr: moveHdr, actions: moveHdrActions } = makeCardHeader('Speed');
    moveCard.appendChild(moveHdr);
    const moveRow1 = document.createElement('div');
    moveRow1.className = 'pf-speed-top-grid';
    moveRow1.append(
      makePill('SPEED', 'Land'),
      makeTerm(
        'Base (ft)',
        makeBoxNum(char.speedFt, (n) => {
          char.speedFt = Math.max(0, n);
        })
      ),
      makeTerm(
        'Sq.',
        makeBoxNum(Math.floor(char.speedFt / 5), () => {}, true)
      ),
      makeTerm(
        'With Armor',
        makeBoxNum(bio.speeds?.armorFt ?? char.speedFt, (n) => {
          bio.speeds!.armorFt = Math.max(0, n);
        })
      )
    );
    const moveRow2 = document.createElement('div');
    moveRow2.className = 'pf-speed-sub-grid';
    moveRow2.append(
      makeTerm(
        'Fly',
        makeBoxNum(bio.speeds?.flyFt ?? 0, (n) => {
          bio.speeds!.flyFt = Math.max(0, n);
        })
      ),
      makeTerm(
        'Swim',
        makeBoxNum(bio.speeds?.swimFt ?? 0, (n) => {
          bio.speeds!.swimFt = Math.max(0, n);
        })
      ),
      makeTerm(
        'Climb',
        makeBoxNum(bio.speeds?.climbFt ?? 0, (n) => {
          bio.speeds!.climbFt = Math.max(0, n);
        })
      ),
      makeTerm(
        'Burrow',
        makeBoxNum(bio.speeds?.burrowFt ?? 0, (n) => {
          bio.speeds!.burrowFt = Math.max(0, n);
        })
      )
    );
    moveCard.append(moveRow1, moveRow2);
    attachRuleExpander(moveCard, 'speed', [], moveHdrActions);

    // --- Skills Table ---
    const skillsCard = document.createElement('div');
    skillsCard.className = 'pf-card';
    const addSkBtn = document.createElement('button');
    addSkBtn.type = 'button';
    addSkBtn.className = 'mini-btn mini-btn-xs';
    addSkBtn.textContent = '+ Skill';
    addSkBtn.disabled = !canEditCharacter(char);
    addSkBtn.addEventListener('click', () => {
      const name = window.prompt('New skill name:', 'Custom Skill');
      if (!name || !name.trim()) return;
      char.skills.push({
        name: name.trim(),
        ability: 'int',
        ranks: 0,
        classSkill: false,
        miscMod: 0,
      });
      schedulePersist();
      renderAll();
    });
    const { hdr: skHdr, actions: skHdrActions } = makeCardHeader(
      'Skills (☑ Class Skill · * Trained Only)',
      addSkBtn
    );

    const skCols = document.createElement('div');
    skCols.className = 'pf-skill-row';
    skCols.innerHTML =
      '<span class="pf-col-hdr">CS</span><span class="pf-col-hdr" style="text-align:left;">Skill Names</span><span class="pf-col-hdr">Total</span><span class="pf-col-hdr">Abil</span><span class="pf-col-hdr">Ranks</span><span class="pf-col-hdr">Misc</span>';

    const skList = document.createElement('div');

    function renderSkillsRows(): void {
      skList.textContent = '';
      const hidden = new Set(bio.hiddenSkills ?? []);
      calc.skills.forEach((sk, idx) => {
        if (hidden.has(sk.name)) return;
        const raw = char.skills[idx];
        const row = document.createElement('div');
        row.className = 'pf-skill-row';

        const csChk = document.createElement('input');
        csChk.type = 'checkbox';
        csChk.checked = raw.classSkill;
        csChk.disabled = !canEditCharacter(char);
        csChk.addEventListener('change', () => {
          raw.classSkill = csChk.checked;
          schedulePersist();
          renderAll();
        });

        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'pf-skill-name-btn';
        nameBtn.textContent = raw.name;
        nameBtn.title = `Roll ${sk.name} (1d20 ${formatSigned(sk.total)})`;
        nameBtn.addEventListener('click', () => {
          void callbacks.onRoll(
            `${char.name} · ${sk.name}`,
            `1d20 ${formatSigned(sk.total)}`
          );
        });

        const totBox = document.createElement('div');
        totBox.className = 'pf-static-box';
        totBox.textContent = formatSigned(sk.total);

        const abilTag = document.createElement('span');
        abilTag.className = 'pf-col-hdr';
        abilTag.textContent = `=${raw.ability.toUpperCase()}`;

        const rIn = makeBoxNum(raw.ranks, (n) => {
          raw.ranks = Math.max(0, n);
        });
        const mIn = makeBoxNum(raw.miscMod, (n) => {
          raw.miscMod = n;
        });

        row.append(csChk, nameBtn, totBox, abilTag, rIn, mIn);
        skList.appendChild(row);
      });
    }

    renderSkillsRows();
    skillsCard.append(skHdr, skCols, skList);
    attachRuleExpander(
      skillsCard,
      'skills',
      [
        { value: 'skills', label: 'All Skills' },
        ...char.skills.map((s) => ({
          value: `skill:${s.name}`,
          label: s.name,
        })),
      ],
      skHdrActions
    );
    // Languages
    const langCard = document.createElement('div');
    langCard.className = 'pf-card';
    const langHdr = document.createElement('div');
    langHdr.className = 'pf-card-hdr';
    langHdr.textContent = 'Languages';
    const langIn = makeLineText(char.languages, (v) => {
      char.languages = v;
    });
    langCard.append(langHdr, langIn);

    rightCol.append(skillsCard, moveCard, langCard);

    twoCol.append(leftCol, rightCol);
    pane.appendChild(twoCol);
  }

  function renderPage2(): void {
    const tabPane = win.tabPanes['Page 2'];
    tabPane.textContent = '';
    const pane = document.createElement('div');
    pane.className = 'pf-sheet';
    tabPane.appendChild(pane);
    const calc = calculateCharacterStats(char);
    const bio = ensureBio();

    if (!Array.isArray(char.traits)) char.traits = [];
    if (!Array.isArray(char.racialAbilities)) char.racialAbilities = [];
    if (!Array.isArray(char.templateAbilities)) char.templateAbilities = [];
    if (!Array.isArray(char.factionAbilities)) char.factionAbilities = [];

    function makeCodexLaunchBtn(
      item: { name: string; ruleId?: number | null },
      opts?: { categories?: string[]; fallbackQuery?: string }
    ): HTMLButtonElement {
      const refBtn = document.createElement('button');
      refBtn.type = 'button';
      refBtn.className = 'mini-btn mini-btn-xs';
      refBtn.style.padding = '2px 6px';
      refBtn.textContent = 'Codex';
      refBtn.title = `Open "${item.name}" in Codex`;
      refBtn.addEventListener('click', async () => {
        if (item.ruleId) {
          callbacks.onInspectRule?.(item.ruleId);
          return;
        }
        if (callbacks.onSearchCodex) {
          const matchedId = await callbacks.onSearchCodex(item.name, opts);
          if (matchedId && canEditCharacter(char)) {
            item.ruleId = matchedId;
            schedulePersist();
          }
          return;
        }
        const queries = buildCodexSearchQueries(item.name, opts?.fallbackQuery);
        for (const q of queries) {
          try {
            const { rules } = await api.searchPf1eRules({ q, limit: 8 });
            if (rules.length > 0) {
              const best =
                rules.find((r) => r.title.toLowerCase() === q.toLowerCase()) ??
                rules[0];
              if (canEditCharacter(char)) {
                item.ruleId = best.id;
                schedulePersist();
              }
              callbacks.onInspectRule?.(best.id);
              return;
            }
          } catch {
            // continue to next candidate
          }
        }
      });
      return refBtn;
    }

    const grid = document.createElement('div');
    grid.className = 'pf-page2-grid';

    // 1. AC ITEMS (spans cols 1-2 at top)
    const acCard = document.createElement('div');
    acCard.className = 'pf-card pf-ac-items-wrap';
    const acHdr = document.createElement('div');
    acHdr.className = 'pf-card-hdr';
    const acTitle = document.createElement('span');
    acTitle.textContent = 'AC Items';
    const addAcBtn = document.createElement('button');
    addAcBtn.type = 'button';
    addAcBtn.className = 'mini-btn';
    addAcBtn.style.padding = '2px 8px';
    addAcBtn.textContent = '+ AC Item';
    addAcBtn.disabled = !canEditCharacter(char);
    addAcBtn.addEventListener('click', () => {
      char.acItems.push({
        id: `ac-${Date.now()}`,
        name: 'Chain Shirt',
        kind: 'armor',
        acBonus: 4,
        maxDex: 4,
        armorCheckPenalty: -2,
        arcaneSpellFailure: 20,
        weight: 25,
        properties: '',
        equipped: true,
      });
      schedulePersist();
      renderAll();
    });
    acHdr.append(acTitle, addAcBtn);
    acCard.appendChild(acHdr);

    const acColHdr = document.createElement('div');
    acColHdr.className = 'pf-table-row';
    acColHdr.style.gridTemplateColumns =
      '18px 1.2fr 44px 66px 40px 40px 40px 1fr auto auto 24px';
    acColHdr.innerHTML =
      '<span class="pf-col-hdr">Eq</span><span class="pf-col-hdr" style="text-align:left;">Item</span><span class="pf-col-hdr">Bonus</span><span class="pf-col-hdr">Type</span><span class="pf-col-hdr">ACP</span><span class="pf-col-hdr">SF%</span><span class="pf-col-hdr">Wt</span><span class="pf-col-hdr">Props</span><span></span><span></span><span></span>';
    acCard.appendChild(acColHdr);

    let totalAcWt = 0;
    let totalSf = 0;
    for (const ac of char.acItems) {
      if (ac.equipped) {
        totalAcWt += ac.weight ?? 0;
        totalSf += ac.arcaneSpellFailure ?? 0;
      }
      const acKey = `ac:${ac.id}`;
      const acOpen = expandedSections.has(acKey);
      const row = document.createElement('div');
      row.className = 'pf-table-row';
      row.style.gridTemplateColumns =
        '18px 1.2fr 44px 66px 40px 40px 40px 1fr auto auto 24px';
      const eq = document.createElement('input');
      eq.type = 'checkbox';
      eq.checked = ac.equipped;
      eq.disabled = !canEditCharacter(char);
      eq.addEventListener('change', () => {
        ac.equipped = eq.checked;
        schedulePersist();
        renderAll();
      });
      const nIn = makeLineText(ac.name, (v) => {
        ac.name = v;
        ac.ruleId = null;
      });
      const bIn = makeBoxNum(ac.acBonus, (n) => {
        ac.acBonus = n;
      });
      const typeSel = document.createElement('select');
      typeSel.className = 'pf-line-input';
      typeSel.disabled = !canEditCharacter(char);
      typeSel.innerHTML =
        '<option value="armor">Armor</option><option value="shield">Shield</option><option value="natural">Natural</option><option value="deflection">Deflect</option><option value="dodge">Dodge</option><option value="misc">Misc</option>';
      typeSel.value = ac.kind;
      typeSel.addEventListener('change', () => {
        ac.kind = typeSel.value as typeof ac.kind;
        schedulePersist();
        renderAll();
      });
      const acpIn = makeBoxNum(ac.armorCheckPenalty, (n) => {
        ac.armorCheckPenalty = n;
      });
      const sfIn = makeBoxNum(ac.arcaneSpellFailure, (n) => {
        ac.arcaneSpellFailure = n;
      });
      const wtIn = makeBoxNum(ac.weight ?? 0, (n) => {
        ac.weight = n;
      });
      const propIn = makeLineText(ac.properties ?? '', (v) => {
        ac.properties = v;
      });
      const acExpBtn = document.createElement('button');
      acExpBtn.type = 'button';
      acExpBtn.className = 'mini-btn mini-btn-xs';
      acExpBtn.textContent = acOpen ? '▴' : '⚙';
      acExpBtn.title = 'Expand rule notes / summary';
      acExpBtn.addEventListener('click', () => {
        if (expandedSections.has(acKey)) expandedSections.delete(acKey);
        else expandedSections.add(acKey);
        renderAll();
      });
      const acCodexBtn = makeCodexLaunchBtn(ac, {
        categories: ['equipment', 'magic-items'],
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.acItems = char.acItems.filter((x) => x.id !== ac.id);
        schedulePersist();
        renderAll();
      });
      row.append(
        eq,
        nIn,
        bIn,
        typeSel,
        acpIn,
        sfIn,
        wtIn,
        propIn,
        acExpBtn,
        acCodexBtn,
        delBtn
      );
      acCard.appendChild(row);
      if (acOpen) {
        const acNote = makeLineText(
          ac.summary ?? '',
          (v) => {
            ac.summary = v;
          },
          'Rule summary / notes...'
        );
        acCard.appendChild(acNote);
      }
    }
    const acTot = document.createElement('div');
    acTot.className = 'vtt-status-text';
    acTot.textContent = `TOTALS: Bonus ${formatSigned(calc.ac.armor + calc.ac.shield + calc.ac.natural + calc.ac.deflection + calc.ac.dodge + calc.ac.misc)} | ACP ${calc.ac.armorCheckPenalty} | Spell Fail ${totalSf}% | Wt ${totalAcWt} lbs`;
    acCard.appendChild(acTot);
    grid.appendChild(acCard);

    // 2. BOTTOM LEFT: GEAR, CARRYING CAPACITY, MONEY
    const col1 = document.createElement('div');
    col1.className = 'pf-col';

    const gearCard = document.createElement('div');
    gearCard.className = 'pf-card';
    const gHdr = document.createElement('div');
    gHdr.className = 'pf-card-hdr';
    const gTitle = document.createElement('span');
    gTitle.textContent = 'Gear';
    const addGBtn = document.createElement('button');
    addGBtn.type = 'button';
    addGBtn.className = 'mini-btn';
    addGBtn.style.padding = '2px 8px';
    addGBtn.textContent = '+ Item';
    addGBtn.disabled = !canEditCharacter(char);
    addGBtn.addEventListener('click', () => {
      char.gear.push({
        id: `gear-${Date.now()}`,
        name: 'Backpack',
        kind: 'gear',
        quantity: 1,
        weight: 2,
      });
      schedulePersist();
      renderAll();
    });
    gHdr.append(gTitle, addGBtn);
    gearCard.appendChild(gHdr);

    let gearWt = 0;
    for (const g of char.gear) {
      gearWt += (g.weight ?? 0) * (g.quantity ?? 1);
      const gKey = `gear:${g.id}`;
      const gOpen = expandedSections.has(gKey);
      const row = document.createElement('div');
      row.className = 'pf-table-row';
      row.style.gridTemplateColumns = '1fr 40px 40px auto auto 24px';
      const nIn = makeLineText(g.name, (v) => {
        g.name = v;
        g.ruleId = null;
      });
      const qtyIn = makeBoxNum(g.quantity ?? 1, (n) => {
        g.quantity = Math.max(0, n);
      });
      qtyIn.title = 'Qty';
      const wtIn = makeBoxNum(g.weight ?? 0, (n) => {
        g.weight = Math.max(0, n);
      });
      wtIn.title = 'Wt (lbs)';
      const gExpBtn = document.createElement('button');
      gExpBtn.type = 'button';
      gExpBtn.className = 'mini-btn mini-btn-xs';
      gExpBtn.textContent = gOpen ? '▴' : '⚙';
      gExpBtn.title = 'Expand rule notes / summary';
      gExpBtn.addEventListener('click', () => {
        if (expandedSections.has(gKey)) expandedSections.delete(gKey);
        else expandedSections.add(gKey);
        renderAll();
      });
      const gCodexBtn = makeCodexLaunchBtn(g, {
        categories: ['equipment', 'magic-items', 'magic'],
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.gear = char.gear.filter((x) => x.id !== g.id);
        schedulePersist();
        renderAll();
      });
      row.append(nIn, qtyIn, wtIn, gExpBtn, gCodexBtn, delBtn);
      gearCard.appendChild(row);
      if (gOpen) {
        const gNote = makeLineText(
          g.summary ?? '',
          (v) => {
            g.summary = v;
          },
          'Item rules / charges / notes...'
        );
        gearCard.appendChild(gNote);
      }
    }

    const totalWeight = Math.round((gearWt + totalAcWt) * 100) / 100;
    const heavy = calcHeavyLoad(calc.abilities.str.total);
    const light = Math.floor(heavy / 3);
    const med = Math.floor((heavy * 2) / 3);

    const wtSum = document.createElement('div');
    wtSum.className = 'vtt-status-text';
    wtSum.textContent = `Total Weight: ${totalWeight} lbs | Light ≤${light} / Med ≤${med} / Heavy ≤${heavy} | Drag ${heavy * 5}`;
    gearCard.appendChild(wtSum);

    // Money Card
    const moneyCard = document.createElement('div');
    moneyCard.className = 'pf-card';
    const mHdr = document.createElement('div');
    mHdr.className = 'pf-card-hdr';
    mHdr.textContent = 'Money';
    const mRow = document.createElement('div');
    mRow.className = 'pf-money-grid';
    mRow.append(
      makeTerm(
        'CP',
        makeBoxNum(bio.money!.cp, (n) => {
          bio.money!.cp = n;
        })
      ),
      makeTerm(
        'SP',
        makeBoxNum(bio.money!.sp, (n) => {
          bio.money!.sp = n;
        })
      ),
      makeTerm(
        'GP',
        makeBoxNum(bio.money!.gp, (n) => {
          bio.money!.gp = n;
        })
      ),
      makeTerm(
        'PP',
        makeBoxNum(bio.money!.pp, (n) => {
          bio.money!.pp = n;
        })
      )
    );
    moneyCard.append(mHdr, mRow);
    col1.append(gearCard, moneyCard);
    grid.appendChild(col1);

    // 3. BOTTOM CENTER: FEATS, RACIAL, TEMPLATE, FACTION, TRAITS, SPECIAL ABILITIES, XP
    const col2 = document.createElement('div');
    col2.className = 'pf-col';

    const featureSections: Array<{
      label: string;
      key:
        | 'feats'
        | 'racialAbilities'
        | 'templateAbilities'
        | 'factionAbilities'
        | 'traits'
        | 'specialAbilities';
      kind: 'feat' | 'racial' | 'template' | 'faction' | 'trait' | 'special';
      categories: string[];
      fallbackQuery?: string;
    }> = [
      { label: 'Feats', key: 'feats', kind: 'feat', categories: ['feats'] },
      {
        label: 'Racial Abilities',
        key: 'racialAbilities',
        kind: 'racial',
        categories: ['races', 'traits', 'feats'],
        fallbackQuery: char.race || undefined,
      },
      {
        label: 'Template Abilities',
        key: 'templateAbilities',
        kind: 'template',
        categories: ['bestiary', 'races', 'classes'],
      },
      {
        label: 'Faction Abilities',
        key: 'factionAbilities',
        kind: 'faction',
        categories: ['traits', 'gamemastering', 'classes'],
      },
      { label: 'Traits', key: 'traits', kind: 'trait', categories: ['traits'] },
      {
        label: 'Special Abilities',
        key: 'specialAbilities',
        kind: 'special',
        categories: ['classes', 'magic', 'magic-items', 'races', 'feats'],
      },
    ];

    for (const sec of featureSections) {
      const list = (char[sec.key] ?? []) as typeof char.feats;
      char[sec.key] = list;
      const card = document.createElement('div');
      card.className = 'pf-card';
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'mini-btn';
      addBtn.style.padding = '2px 8px';
      addBtn.textContent = '+ Add';
      addBtn.disabled = !canEditCharacter(char);
      addBtn.addEventListener('click', () => {
        list.push({
          id: `${sec.kind}-${Date.now()}`,
          name: `New ${sec.kind}`,
          kind: sec.kind,
        });
        schedulePersist();
        renderAll();
      });
      const { hdr, actions: hdrActions } = makeCardHeader(sec.label, addBtn);
      card.appendChild(hdr);

      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'vtt-status-text';
        empty.textContent = 'None';
        card.appendChild(empty);
      }

      for (const item of list) {
        const fKey = `${sec.kind}:${item.id}`;
        const fOpen = expandedSections.has(fKey);
        const row = document.createElement('div');
        row.className = 'pf-table-row';
        row.style.gridTemplateColumns = '1fr auto auto 24px';
        const nIn = makeLineText(item.name, (v) => {
          item.name = v;
          item.ruleId = null;
        });
        row.appendChild(nIn);
        const fExpBtn = document.createElement('button');
        fExpBtn.type = 'button';
        fExpBtn.className = 'mini-btn mini-btn-xs';
        fExpBtn.textContent = fOpen ? '▴' : '⚙';
        fExpBtn.title = 'Expand rule notes / summary';
        fExpBtn.addEventListener('click', () => {
          if (expandedSections.has(fKey)) expandedSections.delete(fKey);
          else expandedSections.add(fKey);
          renderAll();
        });
        row.appendChild(fExpBtn);
        row.appendChild(
          makeCodexLaunchBtn(item, {
            categories: sec.categories,
            fallbackQuery: sec.fallbackQuery,
          })
        );
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-x';
        delBtn.textContent = '✕';
        delBtn.disabled = !canEditCharacter(char);
        delBtn.addEventListener('click', () => {
          char[sec.key] = list.filter((x) => x.id !== item.id);
          schedulePersist();
          renderAll();
        });
        row.appendChild(delBtn);
        card.appendChild(row);
        if (fOpen) {
          const fNote = makeLineText(
            item.summary ?? '',
            (v) => {
              item.summary = v;
            },
            'Notes / mechanical effect...'
          );
          card.appendChild(fNote);
        }
      }
      attachRuleExpander(
        card,
        `page2:${sec.key}`,
        [
          { value: 'attack', label: 'Attacks' },
          { value: 'damage', label: 'Damage' },
          { value: 'ac', label: 'AC' },
          { value: 'fort', label: 'Fort' },
          { value: 'ref', label: 'Ref' },
          { value: 'will', label: 'Will' },
          { value: 'init', label: 'Init' },
          { value: 'skills', label: 'Skills' },
        ],
        hdrActions
      );
      col2.appendChild(card);
    }

    const xpCard = document.createElement('div');
    xpCard.className = 'pf-card';
    const xpHdr = document.createElement('div');
    xpHdr.className = 'pf-card-hdr';
    xpHdr.textContent = 'Experience Points';
    const xpRow = document.createElement('div');
    xpRow.className = 'pf-xp-grid';
    xpRow.append(
      makeLabeledField(
        'Experience Points',
        makeBoxNum(bio.xp ?? 0, (n) => {
          bio.xp = n;
        }),
        1
      ),
      makeLabeledField(
        'Next Level',
        makeBoxNum(bio.nextLevelXp ?? 2000, (n) => {
          bio.nextLevelXp = n;
        }),
        1
      )
    );
    xpCard.append(xpHdr, xpRow);
    col2.appendChild(xpCard);
    grid.appendChild(col2);

    // 4. RIGHT COLUMN: SPELLS TABLE + SORTED SPELL LIST (0–9, then A–Z)
    const col3 = document.createElement('div');
    col3.className = 'pf-card pf-spells-col';
    const addSpBtn = document.createElement('button');
    addSpBtn.type = 'button';
    addSpBtn.className = 'mini-btn';
    addSpBtn.style.padding = '2px 8px';
    addSpBtn.textContent = '+ Spell';
    addSpBtn.disabled = !canEditCharacter(char);
    addSpBtn.addEventListener('click', () => {
      char.spells.push({
        id: `sp-${Date.now()}`,
        name: 'Magic Missile',
        level: 1,
        school: 'Evocation',
        prepared: 1,
        cast: 0,
      });
      char.spells = sortSpells(char.spells);
      schedulePersist();
      renderAll();
    });
    const { hdr: spHdr, actions: spHdrActions } = makeCardHeader(
      'Spells',
      addSpBtn
    );
    col3.appendChild(spHdr);

    const castBar = document.createElement('div');
    castBar.className = 'pf-formula-row';
    const castSel = document.createElement('select');
    castSel.className = 'pf-line-input';
    castSel.style.width = '70px';
    castSel.disabled = !canEditCharacter(char);
    castSel.innerHTML =
      '<option value="">None</option><option value="int">INT</option><option value="wis">WIS</option><option value="cha">CHA</option>';
    castSel.value = char.castingAbility ?? '';
    castSel.addEventListener('change', () => {
      char.castingAbility = (castSel.value || null) as AbilityKey | null;
      schedulePersist();
      renderAll();
    });
    const concBtn = document.createElement('button');
    concBtn.type = 'button';
    concBtn.className = 'pf-roll-box';
    concBtn.textContent = `Conc ${formatSigned(calc.concentration)}`;
    concBtn.addEventListener('click', () => {
      void callbacks.onRoll(
        `${char.name} · Concentration`,
        `1d20 ${formatSigned(calc.concentration)}`
      );
    });
    castBar.append(
      makeTerm('Stat', castSel),
      makeTerm(
        'CL',
        makeBoxNum(char.casterLevel, (n) => {
          char.casterLevel = Math.max(0, n);
        })
      ),
      concBtn
    );
    col3.appendChild(castBar);

    const domIn = makeLabeledField(
      'Domains / Specialty School',
      makeLineText(bio.spellDomains ?? '', (v) => {
        bio.spellDomains = v;
      })
    );
    col3.appendChild(domIn);

    const sortedSpells = sortSpells(char.spells);
    let lastLevel: number | null = null;
    for (const sp of sortedSpells) {
      const normLevel = Math.max(0, Math.min(9, Math.floor(sp.level || 0)));
      if (normLevel !== lastLevel) {
        lastLevel = normLevel;
        const lvlHdr = document.createElement('div');
        lvlHdr.className = 'pf-col-hdr';
        lvlHdr.style.marginTop = '6px';
        lvlHdr.style.paddingBottom = '2px';
        lvlHdr.style.borderBottom = '1px solid rgba(255,255,255,0.12)';
        lvlHdr.style.textAlign = 'left';
        lvlHdr.textContent =
          normLevel === 0
            ? `Level 0 · Cantrips / Orisons (DC ${calc.spellDcByLevel(0)})`
            : `Level ${normLevel} (DC ${calc.spellDcByLevel(normLevel)})`;
        col3.appendChild(lvlHdr);
      }

      const spKey = `spell:${sp.id}`;
      const spOpen = expandedSections.has(spKey);
      const row = document.createElement('div');
      row.className = 'pf-table-row';
      row.style.gridTemplateColumns = '32px 1fr auto auto auto 24px';
      const sLvl = makeBoxNum(sp.level, (n) => {
        sp.level = Math.max(0, Math.min(9, n));
        char.spells = sortSpells(char.spells);
      });
      const sName = makeLineText(sp.name, (v) => {
        sp.name = v;
        sp.ruleId = null;
        char.spells = sortSpells(char.spells);
      });
      const spExpBtn = document.createElement('button');
      spExpBtn.type = 'button';
      spExpBtn.className = 'mini-btn mini-btn-xs';
      spExpBtn.textContent = spOpen ? '▴' : '⚙';
      spExpBtn.title = 'Expand spell notes / summary';
      spExpBtn.addEventListener('click', () => {
        if (expandedSections.has(spKey)) expandedSections.delete(spKey);
        else expandedSections.add(spKey);
        renderAll();
      });
      const spCodexBtn = makeCodexLaunchBtn(sp, { categories: ['magic'] });
      const castBtn = document.createElement('button');
      castBtn.type = 'button';
      castBtn.className = 'mini-btn';
      castBtn.style.padding = '2px 6px';
      castBtn.textContent = `Cast (${sp.cast}/${sp.prepared})`;
      castBtn.addEventListener('click', () => {
        sp.cast += 1;
        schedulePersist(true);
        renderAll();
        void callbacks.onPostText(
          `${char.name} casts ${sp.name} (Lvl ${sp.level}, DC ${calc.spellDcByLevel(sp.level)})`
        );
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.spells = char.spells.filter((x) => x.id !== sp.id);
        schedulePersist();
        renderAll();
      });
      row.append(sLvl, sName, spExpBtn, spCodexBtn, castBtn, delBtn);
      col3.appendChild(row);
      if (spOpen) {
        const spNote = makeLineText(
          sp.summary ?? '',
          (v) => {
            sp.summary = v;
          },
          'Spell notes / DC / effect...'
        );
        col3.appendChild(spNote);
      }
    }

    attachRuleExpander(col3, 'spells', [], spHdrActions);
    grid.appendChild(col3);
    pane.appendChild(grid);
  }

  function renderConfigTab(): void {
    const tabPane = win.tabPanes['Config'];
    tabPane.textContent = '';
    const pane = document.createElement('div');
    pane.className = 'pf-sheet';
    tabPane.appendChild(pane);
    const calc = calculateCharacterStats(char);

    const clsCard = document.createElement('div');
    clsCard.className = 'pf-card';
    const clsHdr = document.createElement('div');
    clsHdr.className = 'pf-card-hdr';
    const clsTitle = document.createElement('span');
    clsTitle.textContent = `Classes (Total Lvl ${calc.totalLevel})`;
    const clsBtns = document.createElement('div');
    clsBtns.style.display = 'flex';
    clsBtns.style.gap = '4px';

    const syncSkBtn = document.createElement('button');
    syncSkBtn.type = 'button';
    syncSkBtn.className = 'mini-btn';
    syncSkBtn.style.padding = '2px 8px';
    syncSkBtn.textContent = 'Sync Class Skills';
    syncSkBtn.disabled = !canEditCharacter(char);
    syncSkBtn.addEventListener('click', () => {
      syncClassSkills(char);
      schedulePersist();
      renderAll();
    });

    const addClsBtn = document.createElement('button');
    addClsBtn.type = 'button';
    addClsBtn.className = 'mini-btn';
    addClsBtn.style.padding = '2px 8px';
    addClsBtn.textContent = '+ Class';
    addClsBtn.disabled = !canEditCharacter(char);
    addClsBtn.addEventListener('click', () => {
      char.classes.push({
        name: 'Class',
        level: 1,
        hd: 8,
        babProgression: '3/4',
        fortGood: false,
        refGood: false,
        willGood: false,
      });
      syncClassSkills(char);
      schedulePersist();
      renderAll();
    });
    clsBtns.append(syncSkBtn, addClsBtn);
    clsHdr.append(clsTitle, clsBtns);
    clsCard.appendChild(clsHdr);

    char.classes.forEach((cls, idx) => {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';
      const cName = makeLineText(cls.name, (v) => {
        cls.name = v;
        syncClassSkills(char);
      });
      cName.style.flex = '1';
      const cLvl = makeBoxNum(cls.level, (n) => {
        cls.level = Math.max(0, n);
      });
      cLvl.style.width = '40px';
      const babSel = document.createElement('select');
      babSel.className = 'vtt-select';
      babSel.style.width = '70px';
      babSel.disabled = !canEditCharacter(char);
      babSel.innerHTML =
        '<option value="full">Full</option><option value="3/4">3/4</option><option value="1/2">1/2</option>';
      babSel.value = cls.babProgression;
      babSel.addEventListener('change', () => {
        cls.babProgression = babSel.value as 'full' | '3/4' | '1/2';
        schedulePersist();
        renderAll();
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = '✕';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.classes.splice(idx, 1);
        syncClassSkills(char);
        schedulePersist();
        renderAll();
      });
      row.append(cName, cLvl, babSel, delBtn);
      clsCard.appendChild(row);
    });
    pane.appendChild(clsCard);

    const rCard = document.createElement('div');
    rCard.className = 'pf-card';
    const rHdr = document.createElement('div');
    rHdr.className = 'pf-card-hdr';
    rHdr.textContent = 'PF1e Rule Group Toggles';
    rCard.appendChild(rHdr);

    const toggleDefs: Array<[keyof Pf1eRuleToggles, string]> = [
      ['classSkillBonus', 'Class Skill +3 Bonus'],
      ['armorCheckPenalty', 'Armor Check Penalty'],
      ['maxDexCap', 'Max Dex AC Cap'],
      ['sizeModifiers', 'Size Modifiers'],
      ['iterativeAttacks', 'Iterative Attacks'],
    ];
    for (const [k, label] of toggleDefs) {
      const row = document.createElement('label');
      row.className = 'panel-row';
      row.style.cursor = 'pointer';
      const span = document.createElement('span');
      span.textContent = label;
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = calc.toggles[k];
      chk.disabled = !canEditCharacter(char);
      chk.addEventListener('change', () => {
        char.ruleToggles = { ...(char.ruleToggles ?? {}), [k]: chk.checked };
        schedulePersist();
        renderAll();
      });
      row.append(span, chk);
      rCard.appendChild(row);
    }
    pane.appendChild(rCard);

    const bio = ensureBio();
    const skVisCard = document.createElement('div');
    skVisCard.className = 'pf-card';
    const skVisHdr = document.createElement('div');
    skVisHdr.className = 'pf-card-hdr';
    const skVisTitle = document.createElement('span');
    skVisTitle.textContent = 'Skill Visibility (Page 1)';
    const skVisBtns = document.createElement('div');
    skVisBtns.style.display = 'flex';
    skVisBtns.style.gap = '4px';

    const showAllBtn = document.createElement('button');
    showAllBtn.type = 'button';
    showAllBtn.className = 'mini-btn';
    showAllBtn.style.padding = '2px 8px';
    showAllBtn.textContent = 'Show All';
    showAllBtn.disabled = !canEditCharacter(char);
    showAllBtn.addEventListener('click', () => {
      bio.hiddenSkills = [];
      schedulePersist();
      renderAll();
    });

    const hideUntrainedBtn = document.createElement('button');
    hideUntrainedBtn.type = 'button';
    hideUntrainedBtn.className = 'mini-btn';
    hideUntrainedBtn.style.padding = '2px 8px';
    hideUntrainedBtn.textContent = 'Hide Untrained';
    hideUntrainedBtn.disabled = !canEditCharacter(char);
    hideUntrainedBtn.addEventListener('click', () => {
      bio.hiddenSkills = char.skills
        .filter((s) => s.ranks <= 0 && !s.classSkill && s.miscMod === 0)
        .map((s) => s.name);
      schedulePersist();
      renderAll();
    });
    skVisBtns.append(showAllBtn, hideUntrainedBtn);
    skVisHdr.append(skVisTitle, skVisBtns);
    skVisCard.appendChild(skVisHdr);

    const skVisGrid = document.createElement('div');
    skVisGrid.style.display = 'grid';
    skVisGrid.style.gridTemplateColumns = 'repeat(3, 1fr)';
    skVisGrid.style.gap = '4px 8px';
    const hiddenSet = new Set(bio.hiddenSkills ?? []);
    for (const sk of char.skills) {
      const lbl = document.createElement('label');
      lbl.style.display = 'flex';
      lbl.style.alignItems = 'center';
      lbl.style.gap = '5px';
      lbl.style.cursor = 'pointer';
      lbl.style.fontSize = '11px';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = !hiddenSet.has(sk.name);
      chk.disabled = !canEditCharacter(char);
      chk.addEventListener('change', () => {
        const next = new Set(bio.hiddenSkills ?? []);
        if (chk.checked) {
          next.delete(sk.name);
        } else {
          next.add(sk.name);
        }
        bio.hiddenSkills = Array.from(next);
        schedulePersist();
        renderPage1();
      });
      const txt = document.createElement('span');
      txt.textContent = sk.name;
      lbl.append(chk, txt);
      skVisGrid.appendChild(lbl);
    }
    skVisCard.appendChild(skVisGrid);
    pane.appendChild(skVisCard);

    const notesCard = document.createElement('div');
    notesCard.className = 'pf-card';
    const notesHdr = document.createElement('div');
    notesHdr.className = 'pf-card-hdr';
    notesHdr.textContent = 'Notes';
    const notes = document.createElement('textarea');
    notes.className = 'vtt-input';
    notes.rows = 4;
    notes.value = char.notes;
    notes.disabled = !canEditCharacter(char);
    notes.addEventListener('change', () => {
      char.notes = notes.value;
      schedulePersist();
    });
    notesCard.append(notesHdr, notes);
    pane.appendChild(notesCard);
  }

  function syncHeaderHp(): void {
    const editable = canEditCharacter(char);
    if (headerHpInput) {
      if (document.activeElement !== headerHpInput) {
        headerHpInput.value = String(char.hp.current);
      }
      headerHpInput.disabled = !editable;
      headerHpInput.title = `Current HP (Max ${char.hp.max})`;
    }
    for (const btn of headerHpBtns) {
      btn.disabled = !editable;
    }
  }

  function renderAll(): void {
    titleEl.textContent = `⠿ ${char.name}`;
    syncHeaderHp();
    renderPage1();
    renderPage2();
    renderConfigTab();
  }

  const setChar = (next: Pf1eCharacter) => {
    char = structuredClone(next);
    const e = openSheets.get(char.id);
    if (e) e.char = char;
  };

  openSheets.set(char.id, { win, char, tokenId, setChar, renderAll });
  renderAll();
  callbacks.onOpenChange?.();
}
