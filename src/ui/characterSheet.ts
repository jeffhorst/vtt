import { api } from '../api';
import {
  calculateCharacterStats,
  formatSigned,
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

export interface CharacterSheetCallbacks {
  onRoll: (label: string, expr: string) => Promise<void>;
  onPostText: (text: string) => Promise<void>;
  onInspectRule?: (ruleId: number) => void;
  onCharacterSaved?: (char: Pf1eCharacter) => void;
  onOpenChange?: () => void;
  getCharactersById?: () => Map<number, Pf1eCharacter>;
}

interface OpenSheetEntry {
  win: FloatingWindowInstance;
  char: Pf1eCharacter;
  tokenId?: number;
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
  entry.win.setOpen(false);
  entry.win.win.remove();
  openSheets.delete(id);
  return wasOpen;
}

export function saveAndRefreshOpenCharacter(char: Pf1eCharacter): void {
  const entry = openSheets.get(char.id);
  if (entry) {
    entry.char = char;
    entry.renderAll();
  }
}

export function refreshAllOpenCharacterSheets(): void {
  for (const entry of openSheets.values()) {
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
  if (char.category === 'pc' || char.ownerId === u.id) return true;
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
    existing.char = initialChar;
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
    closable: true,
    defaultCollapsed: false,
    storageKey: `sheet-${char.id}`,
    onClose: () => {
      win.win.remove();
      openSheets.delete(char.id);
      callbacks.onOpenChange?.();
    },
  });
  win.setOpen(true);

  win.win.addEventListener('pointerdown', () => {
    lastFocusedCharacterId = char.id;
  });

  const titleEl = win.win.querySelector('.floating-win-title') as HTMLElement;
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
      bar.style.display = 'flex';
      bar.style.justifyContent = 'flex-end';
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
      delBtn.textContent = 'X';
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

  function schedulePersist(immediate = false): void {
    if (!canEditCharacter(char)) return;
    clearTimeout(saveTimer);
    const run = async () => {
      try {
        const { character: saved } = await api.updateCharacter(char.id, char);
        char = saved;
        callbacks.onCharacterSaved?.(saved);
      } catch (err) {
        console.warn('Could not save character:', err);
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

  let skillFilter = '';

  function renderPage1(): void {
    const pane = win.tabPanes['Page 1'];
    pane.textContent = '';
    pane.className = 'pf-sheet';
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
      const baseModBtn = document.createElement('button');
      baseModBtn.type = 'button';
      baseModBtn.className = 'pf-roll-box';
      baseModBtn.textContent = formatSigned(baseMod);
      baseModBtn.addEventListener('click', () => {
        void callbacks.onRoll(
          `${char.name} · ${k.toUpperCase()}`,
          `1d20 ${formatSigned(calc.abilities[k].mod)}`
        );
      });

      const tempIn = makeBoxNum(char.abilities.temp[k], (n) => {
        char.abilities.temp[k] = n;
      });

      const totModBtn = document.createElement('button');
      totModBtn.type = 'button';
      totModBtn.className = 'pf-roll-box';
      totModBtn.textContent = formatSigned(calc.abilities[k].mod);
      totModBtn.title = `Total ${calc.abilities[k].total} — Roll ${k.toUpperCase()}`;
      totModBtn.addEventListener('click', () => {
        void callbacks.onRoll(
          `${char.name} · ${k.toUpperCase()}`,
          `1d20 ${formatSigned(calc.abilities[k].mod)}`
        );
      });

      abilTable.append(pill, baseIn, baseModBtn, tempIn, totModBtn);
    }
    abilCard.appendChild(abilTable);
    attachRuleExpander(abilCard, 'abilities', [
      { value: 'str', label: 'STR' },
      { value: 'dex', label: 'DEX' },
      { value: 'con', label: 'CON' },
      { value: 'int', label: 'INT' },
      { value: 'wis', label: 'WIS' },
      { value: 'cha', label: 'CHA' },
    ]);

    // HP / DR / Wounds / Nonlethal / Initiative
    const hpInitCol = document.createElement('div');
    hpInitCol.className = 'pf-hp-init-col';

    const hpCard = document.createElement('div');
    hpCard.className = 'pf-card pf-hp-card';
    const hpTopRow = document.createElement('div');
    hpTopRow.className = 'pf-formula-row';
    hpTopRow.append(
      makePill('HP', 'Hit Points'),
      makeTerm(
        'Total',
        makeBoxNum(char.hp.max, (n) => {
          char.hp.max = n;
        })
      ),
      makeTerm(
        'Temp',
        makeBoxNum(char.hp.temp, (n) => {
          char.hp.temp = n;
        })
      )
    );
    const hpMidRow = document.createElement('div');
    hpMidRow.className = 'pf-formula-row';
    hpMidRow.append(
      makeLabeledField(
        'Wounds / Current HP',
        makeBoxNum(char.hp.current, (n) => {
          char.hp.current = n;
        }),
        1
      ),
      makeLabeledField(
        'Nonlethal Damage',
        makeBoxNum(char.hp.nonlethal, (n) => {
          char.hp.nonlethal = n;
        }),
        1
      )
    );

    const drRaw = (bio.dr ?? '').trim();
    const drMatch = drRaw.match(/^(\d+)\s*\/\s*(.*)$/);
    let drAmount = drMatch ? Number(drMatch[1]) || 0 : Number(drRaw) || 0;
    let drType = drMatch ? drMatch[2].trim() : '';

    const drWrap = document.createElement('div');
    drWrap.style.display = 'flex';
    drWrap.style.alignItems = 'center';
    drWrap.style.gap = '4px';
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
    hpCard.append(hpTopRow, hpMidRow, hpDrRow);
    attachRuleExpander(hpCard, 'hp', [{ value: 'hp', label: 'HP' }]);

    const initCard = document.createElement('div');
    initCard.className = 'pf-card';
    const initRow = document.createElement('div');
    initRow.className = 'pf-formula-row';
    initRow.style.flexWrap = 'nowrap';
    initRow.style.gap = '3px';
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
    initRow.append(
      makePill('INIT', 'Modifier', rollInit),
      makeTerm('Total', initBtn),
      document.createTextNode('='),
      makeTerm('Dex', makeBoxNum(calc.abilities.dex.mod, () => {}, true)),
      document.createTextNode('+'),
      makeTerm(
        'Misc',
        makeBoxNum(char.initMisc, (n) => {
          char.initMisc = n;
        })
      )
    );
    initCard.appendChild(initRow);
    attachRuleExpander(initCard, 'init', [{ value: 'init', label: 'Initiative' }]);

    hpInitCol.append(hpCard, initCard);
    abilHpGrid.append(abilCard, hpInitCol);
    leftCol.appendChild(abilHpGrid);

    // --- AC / Touch / Flat-Footed (labels, values, values) ---
    const acCard = document.createElement('div');
    acCard.className = 'pf-card';
    const acGrid = document.createElement('div');
    acGrid.className = 'pf-ac-grid';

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
    attachRuleExpander(acCard, 'ac', [
      { value: 'ac', label: 'AC (Misc)' },
      { value: 'armor', label: 'Armor' },
      { value: 'shield', label: 'Shield' },
      { value: 'natural', label: 'Natural' },
      { value: 'deflection', label: 'Deflection' },
      { value: 'dodge', label: 'Dodge' },
      { value: 'touch', label: 'Touch AC' },
      { value: 'flatFooted', label: 'Flat-Footed AC' },
    ]);
    leftCol.appendChild(acCard);

    // --- Saving Throws ---
    const savesCard = document.createElement('div');
    savesCard.className = 'pf-card';
    const saveDefs: Array<['fort' | 'ref' | 'will', string, string, number, number, number]> = [
      ['fort', 'FORTITUDE', '(Constitution)', calc.saves.fort, calc.saves.baseFort, calc.abilities.con.mod],
      ['ref', 'REFLEX', '(Dexterity)', calc.saves.ref, calc.saves.baseRef, calc.abilities.dex.mod],
      ['will', 'WILL', '(Wisdom)', calc.saves.will, calc.saves.baseWill, calc.abilities.wis.mod],
    ];
    for (const [sKey, sLabel, sSub, sTotal, sBase, sAbil] of saveDefs) {
      const sRow = document.createElement('div');
      sRow.className = 'pf-formula-row';
      const rollSave = () => {
        void callbacks.onRoll(
          `${char.name} · ${sLabel}`,
          `1d20 ${formatSigned(sTotal)}`
        );
      };
      const rollBtn = document.createElement('button');
      rollBtn.type = 'button';
      rollBtn.className = 'pf-roll-box';
      rollBtn.textContent = formatSigned(sTotal);
      rollBtn.addEventListener('click', rollSave);
      const pill = makePill(sLabel, sSub, rollSave);
      pill.style.width = '92px';
      sRow.append(
        pill,
        makeTerm('Total', rollBtn),
        document.createTextNode('='),
        makeTerm('Base', makeBoxNum(sBase, () => {}, true)),
        document.createTextNode('+'),
        makeTerm('Abil', makeBoxNum(sAbil, () => {}, true)),
        document.createTextNode('+'),
        makeTerm(
          'Misc',
          makeBoxNum(char.saveMisc[sKey], (n) => {
            char.saveMisc[sKey] = n;
          })
        )
      );
      savesCard.appendChild(sRow);
    }
    attachRuleExpander(savesCard, 'saves', [
      { value: 'fort', label: 'Fortitude' },
      { value: 'ref', label: 'Reflex' },
      { value: 'will', label: 'Will' },
    ]);
    leftCol.appendChild(savesCard);

    // --- BAB / Spell Resistance / CMB / CMD ---
    const combCard = document.createElement('div');
    combCard.className = 'pf-card';
    const babRow = document.createElement('div');
    babRow.className = 'pf-formula-row';
    const babVal = makeLineText(
      calc.iterativeBab.map(formatSigned).join('/'),
      () => {}
    );
    babVal.readOnly = true;
    babVal.style.width = '88px';
    babVal.style.textAlign = 'center';
    const srIn = makeBoxNum(bio.sr ?? 0, (n) => {
      bio.sr = n;
    });
    babRow.append(
      makePill('BASE ATTACK BONUS'),
      babVal,
      makePill('SPELL RESISTANCE'),
      srIn
    );

    const cmbRow = document.createElement('div');
    cmbRow.className = 'pf-formula-row';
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
    const cmbPill = makePill('CMB', undefined, rollCmb);
    cmbPill.style.width = '54px';
    cmbRow.append(
      cmbPill,
      makeTerm('Total', cmbBtn),
      document.createTextNode('='),
      makeTerm('B.A.B.', makeBoxNum(calc.bab, () => {}, true)),
      document.createTextNode('+'),
      makeTerm('Str', makeBoxNum(calc.abilities.str.mod, () => {}, true)),
      document.createTextNode('+'),
      makeTerm('Size', makeBoxNum(-calc.ac.size, () => {}, true))
    );

    const cmdRow = document.createElement('div');
    cmdRow.className = 'pf-formula-row';
    const cmdPill = makePill('CMD');
    cmdPill.style.width = '54px';
    cmdRow.append(
      cmdPill,
      makeTerm('Total', makeBoxNum(calc.cmd, () => {}, true)),
      document.createTextNode('='),
      makeTerm('B.A.B.', makeBoxNum(calc.bab, () => {}, true)),
      document.createTextNode('+'),
      makeTerm('Str', makeBoxNum(calc.abilities.str.mod, () => {}, true)),
      document.createTextNode('+'),
      makeTerm('Dex', makeBoxNum(calc.abilities.dex.mod, () => {}, true)),
      document.createTextNode('+'),
      makeTerm('Size', makeBoxNum(-calc.ac.size, () => {}, true)),
      document.createTextNode('+ 10')
    );

    combCard.append(babRow, cmbRow, cmdRow);
    attachRuleExpander(combCard, 'combat', [
      { value: 'cmb', label: 'CMB' },
      { value: 'cmd', label: 'CMD' },
      { value: 'attack', label: 'All Attacks' },
      { value: 'damage', label: 'All Damage' },
    ]);
    leftCol.appendChild(combCard);

    // --- Weapons (2-row Paizo weapon blocks) ---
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
    leftCol.appendChild(weapHdr);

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
      delBtn.textContent = 'X';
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
        wDrawer.style.padding = '6px';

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
          mDel.textContent = 'X';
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

      leftCol.appendChild(wCard);
    }

    // --- RIGHT COLUMN: Speed (Land/Fly/Swim/Climb/Burrow) ---
    const moveCard = document.createElement('div');
    moveCard.className = 'pf-card';
    const moveRow1 = document.createElement('div');
    moveRow1.className = 'pf-formula-row';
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
    moveRow2.className = 'pf-formula-row';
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
    attachRuleExpander(moveCard, 'speed', []);
    rightCol.appendChild(moveCard);

    // --- Skills Table ---
    const skillsCard = document.createElement('div');
    skillsCard.className = 'pf-card';
    const skHdr = document.createElement('div');
    skHdr.className = 'pf-card-hdr';
    const skTitle = document.createElement('span');
    skTitle.textContent = 'Skills (☑ Class Skill · * Trained Only)';
    const addSkBtn = document.createElement('button');
    addSkBtn.type = 'button';
    addSkBtn.className = 'mini-btn';
    addSkBtn.style.padding = '2px 8px';
    addSkBtn.textContent = '+ Skill';
    addSkBtn.disabled = !canEditCharacter(char);
    addSkBtn.addEventListener('click', () => {
      char.skills.push({
        name: 'Custom Skill',
        ability: 'int',
        ranks: 0,
        classSkill: false,
        miscMod: 0,
      });
      schedulePersist();
      renderAll();
    });
    skHdr.append(skTitle, addSkBtn);

    const filterIn = document.createElement('input');
    filterIn.type = 'text';
    filterIn.className = 'vtt-input';
    filterIn.style.padding = '3px 6px';
    filterIn.placeholder = 'Filter skills...';
    filterIn.value = skillFilter;

    const skCols = document.createElement('div');
    skCols.className = 'pf-skill-row';
    skCols.innerHTML =
      '<span class="pf-col-hdr">CS</span><span class="pf-col-hdr" style="text-align:left;">Skill Names</span><span class="pf-col-hdr">Total</span><span class="pf-col-hdr">Abil</span><span class="pf-col-hdr">Ranks</span><span class="pf-col-hdr">Misc</span>';

    const skList = document.createElement('div');

    function renderSkillsRows(): void {
      skList.textContent = '';
      const q = skillFilter.trim().toLowerCase();
      const hidden = new Set(bio.hiddenSkills ?? []);
      calc.skills.forEach((sk, idx) => {
        if (hidden.has(sk.name)) return;
        if (q && !sk.name.toLowerCase().includes(q)) return;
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

        const nIn = makeLineText(raw.name, (v) => {
          raw.name = v;
        });

        const totBtn = document.createElement('button');
        totBtn.type = 'button';
        totBtn.className = 'pf-roll-box';
        totBtn.textContent = formatSigned(sk.total);
        totBtn.addEventListener('click', () => {
          void callbacks.onRoll(
            `${char.name} · ${sk.name}`,
            `1d20 ${formatSigned(sk.total)}`
          );
        });

        const abilTag = document.createElement('span');
        abilTag.className = 'pf-col-hdr';
        abilTag.textContent = `=${raw.ability.toUpperCase()}`;

        const rIn = makeBoxNum(raw.ranks, (n) => {
          raw.ranks = Math.max(0, n);
        });
        const mIn = makeBoxNum(raw.miscMod, (n) => {
          raw.miscMod = n;
        });

        row.append(csChk, nIn, totBtn, abilTag, rIn, mIn);
        skList.appendChild(row);
      });
    }

    filterIn.addEventListener('input', () => {
      skillFilter = filterIn.value;
      renderSkillsRows();
    });

    renderSkillsRows();
    skillsCard.append(skHdr, filterIn, skCols, skList);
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
      skHdr
    );
    rightCol.appendChild(skillsCard);

    // Conditional Modifiers & Languages
    const condCard = document.createElement('div');
    condCard.className = 'pf-card';
    const condHdr = document.createElement('div');
    condHdr.className = 'pf-card-hdr';
    condHdr.textContent = 'Conditional Modifiers';
    const condIn = makeLineText(bio.conditionalModifiers ?? '', (v) => {
      bio.conditionalModifiers = v;
    });
    condCard.append(condHdr, condIn);

    const langCard = document.createElement('div');
    langCard.className = 'pf-card';
    const langHdr = document.createElement('div');
    langHdr.className = 'pf-card-hdr';
    langHdr.textContent = 'Languages';
    const langIn = makeLineText(char.languages, (v) => {
      char.languages = v;
    });
    langCard.append(langHdr, langIn);

    rightCol.append(condCard, langCard);

    twoCol.append(leftCol, rightCol);
    pane.appendChild(twoCol);
  }

  function renderPage2(): void {
    const pane = win.tabPanes['Page 2'];
    pane.textContent = '';
    pane.className = 'pf-sheet';
    const calc = calculateCharacterStats(char);
    const bio = ensureBio();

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
    acColHdr.style.gridTemplateColumns = '18px 1.2fr 48px 70px 44px 44px 44px 1fr 26px';
    acColHdr.innerHTML =
      '<span class="pf-col-hdr">Eq</span><span class="pf-col-hdr" style="text-align:left;">Item</span><span class="pf-col-hdr">Bonus</span><span class="pf-col-hdr">Type</span><span class="pf-col-hdr">ACP</span><span class="pf-col-hdr">SF%</span><span class="pf-col-hdr">Wt</span><span class="pf-col-hdr">Props</span><span></span>';
    acCard.appendChild(acColHdr);

    let totalAcWt = 0;
    let totalSf = 0;
    for (const ac of char.acItems) {
      if (ac.equipped) {
        totalAcWt += ac.weight ?? 0;
        totalSf += ac.arcaneSpellFailure ?? 0;
      }
      const row = document.createElement('div');
      row.className = 'pf-table-row';
      row.style.gridTemplateColumns = '18px 1.2fr 48px 70px 44px 44px 44px 1fr 26px';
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
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'X';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.acItems = char.acItems.filter((x) => x.id !== ac.id);
        schedulePersist();
        renderAll();
      });
      row.append(eq, nIn, bIn, typeSel, acpIn, sfIn, wtIn, propIn, delBtn);
      acCard.appendChild(row);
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
      const row = document.createElement('div');
      row.className = 'pf-table-row';
      row.style.gridTemplateColumns = '1fr 44px 44px 26px';
      const nIn = makeLineText(g.name, (v) => {
        g.name = v;
      });
      const qtyIn = makeBoxNum(g.quantity ?? 1, (n) => {
        g.quantity = Math.max(0, n);
      });
      qtyIn.title = 'Qty';
      const wtIn = makeBoxNum(g.weight ?? 0, (n) => {
        g.weight = Math.max(0, n);
      });
      wtIn.title = 'Wt (lbs)';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'X';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.gear = char.gear.filter((x) => x.id !== g.id);
        schedulePersist();
        renderAll();
      });
      row.append(nIn, qtyIn, wtIn, delBtn);
      gearCard.appendChild(row);
    }

    const totalWeight = gearWt + totalAcWt;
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
    mRow.className = 'pf-formula-row';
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

    // 3. BOTTOM CENTER: FEATS, SPECIAL ABILITIES, XP
    const col2 = document.createElement('div');
    col2.className = 'pf-col';

    for (const [label, key, kind] of [
      ['Feats', 'feats', 'feat'],
      ['Special Abilities', 'specialAbilities', 'special'],
    ] as const) {
      const card = document.createElement('div');
      card.className = 'pf-card';
      const hdr = document.createElement('div');
      hdr.className = 'pf-card-hdr';
      const title = document.createElement('span');
      title.textContent = label;
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'mini-btn';
      addBtn.style.padding = '2px 8px';
      addBtn.textContent = '+ Add';
      addBtn.disabled = !canEditCharacter(char);
      addBtn.addEventListener('click', () => {
        char[key].push({
          id: `${kind}-${Date.now()}`,
          name: `New ${kind}`,
          kind,
        });
        schedulePersist();
        renderAll();
      });
      hdr.append(title, addBtn);
      card.appendChild(hdr);

      for (const item of char[key]) {
        const fKey = `feat:${item.id}`;
        const fOpen = expandedSections.has(fKey);
        const row = document.createElement('div');
        row.className = 'pf-table-row';
        row.style.gridTemplateColumns = item.ruleId
          ? '1fr auto auto 26px'
          : '1fr auto 26px';
        const nIn = makeLineText(item.name, (v) => {
          item.name = v;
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
        if (item.ruleId) {
          const refBtn = document.createElement('button');
          refBtn.type = 'button';
          refBtn.className = 'mini-btn';
          refBtn.style.padding = '2px 6px';
          refBtn.textContent = 'Codex';
          refBtn.addEventListener('click', () => {
            callbacks.onInspectRule?.(item.ruleId!);
          });
          row.appendChild(refBtn);
        }
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-x';
        delBtn.textContent = 'X';
        delBtn.disabled = !canEditCharacter(char);
        delBtn.addEventListener('click', () => {
          char[key] = char[key].filter((x) => x.id !== item.id);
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
      attachRuleExpander(card, `page2:${key}`, [
        { value: 'attack', label: 'Attacks' },
        { value: 'damage', label: 'Damage' },
        { value: 'ac', label: 'AC' },
        { value: 'fort', label: 'Fort' },
        { value: 'ref', label: 'Ref' },
        { value: 'will', label: 'Will' },
        { value: 'init', label: 'Init' },
        { value: 'skills', label: 'Skills' },
      ]);
      col2.appendChild(card);
    }

    const xpCard = document.createElement('div');
    xpCard.className = 'pf-card';
    const xpHdr = document.createElement('div');
    xpHdr.className = 'pf-card-hdr';
    xpHdr.textContent = 'Experience Points';
    const xpRow = document.createElement('div');
    xpRow.className = 'pf-formula-row';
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

    // 4. RIGHT COLUMN: SPELLS TABLE + SPELL LIST
    const col3 = document.createElement('div');
    col3.className = 'pf-card pf-spells-col';
    const spHdr = document.createElement('div');
    spHdr.className = 'pf-card-hdr';
    const spTitle = document.createElement('span');
    spTitle.textContent = 'Spells';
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
      schedulePersist();
      renderAll();
    });
    spHdr.append(spTitle, addSpBtn);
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

    for (const sp of char.spells) {
      const row = document.createElement('div');
      row.className = 'pf-table-row';
      row.style.gridTemplateColumns = '34px 1fr 48px auto 24px';
      const sLvl = makeBoxNum(sp.level, (n) => {
        sp.level = Math.max(0, Math.min(9, n));
      });
      const sName = makeLineText(sp.name, (v) => {
        sp.name = v;
      });
      const dcEl = document.createElement('span');
      dcEl.className = 'pf-col-hdr';
      dcEl.textContent = `DC ${calc.spellDcByLevel(sp.level)}`;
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
      delBtn.textContent = 'X';
      delBtn.disabled = !canEditCharacter(char);
      delBtn.addEventListener('click', () => {
        char.spells = char.spells.filter((x) => x.id !== sp.id);
        schedulePersist();
        renderAll();
      });
      row.append(sLvl, sName, dcEl, castBtn, delBtn);
      col3.appendChild(row);
    }

    attachRuleExpander(col3, 'spells', []);
    grid.appendChild(col3);
    pane.appendChild(grid);
  }

  function renderConfigTab(): void {
    const pane = win.tabPanes['Config'];
    pane.textContent = '';
    pane.className = 'pf-sheet';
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
      delBtn.textContent = 'X';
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

  function renderAll(): void {
    titleEl.textContent = `⠿ ${char.name}`;
    renderPage1();
    renderPage2();
    renderConfigTab();
  }

  openSheets.set(char.id, { win, char, tokenId, renderAll });
  renderAll();
  callbacks.onOpenChange?.();
}
