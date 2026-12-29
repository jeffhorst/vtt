import { api } from '../api';
import {
  calculateCharacterStats,
  formatSigned,
  syncClassSkills,
} from '../pf1e/calc';
import { createBlankCharacterPayload } from './characterSheet';
import { PF1E_SIZES, runtime } from '../state';
import type {
  AbilityKey,
  CampaignSummary,
  CharacterCategory,
  Pf1eCatalogItem,
  Pf1eCatalogSources,
  Pf1eCharacter,
  Pf1eCreationRulesConfig,
  Pf1eGmOverrides,
  Pf1eSize,
} from '../types';
import { createFloatingWindow } from './floatingWindow';

const ABIL_KEYS: AbilityKey[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const ABIL_LABELS: Record<AbilityKey, string> = {
  str: 'STR',
  dex: 'DEX',
  con: 'CON',
  int: 'INT',
  wis: 'WIS',
  cha: 'CHA',
};

const PF1E_POINT_BUY_COST: Record<number, number> = {
  7: -4,
  8: -2,
  9: -1,
  10: 0,
  11: 1,
  12: 2,
  13: 3,
  14: 5,
  15: 7,
  16: 10,
  17: 13,
  18: 17,
};

const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];

const ALIGNMENTS = [
  'Lawful Good',
  'Neutral Good',
  'Chaotic Good',
  'Lawful Neutral',
  'Neutral',
  'Chaotic Neutral',
  'Lawful Evil',
  'Neutral Evil',
  'Chaotic Evil',
];

function defaultCreationRules(): Pf1eCreationRulesConfig {
  return {
    abilityMethod: 'point-buy',
    pointBuyBudget: 20,
    hpMethod: 'max',
    startingLevel: 1,
    startingGold: 150,
    maxTraits: 2,
    publishers: ['Paizo', 'Custom'],
    includeBooks: [],
    excludeBooks: [],
    excludeTags: [],
  };
}

function calcPointBuySpent(base: Record<AbilityKey, number>): number {
  let spent = 0;
  for (const k of ABIL_KEYS) {
    const v = Math.max(7, Math.min(18, Math.round(base[k] ?? 10)));
    spent += PF1E_POINT_BUY_COST[v] ?? 0;
  }
  return spent;
}

function roll4d6DropLowest(): number {
  const rolls = [0, 0, 0, 0].map(() => 1 + Math.floor(Math.random() * 6));
  rolls.sort((a, b) => a - b);
  return rolls[1] + rolls[2] + rolls[3];
}

function rollHpWithMin(hd: number, minVal: number): number {
  const rolled = 1 + Math.floor(Math.random() * Math.max(1, hd));
  return Math.min(hd, Math.max(minVal, rolled));
}

function hpPerLevel(
  hd: number,
  method: Pf1eCreationRulesConfig['hpMethod'],
  isFirstLevel: boolean,
  savedRoll?: number
): number {
  if (isFirstLevel || method === 'max') return hd;
  if (method === 'max-first-min-5') {
    if (typeof savedRoll === 'number' && Number.isFinite(savedRoll)) {
      return Math.min(hd, Math.max(5, savedRoll));
    }
    return rollHpWithMin(hd, 5);
  }
  if (method === 'half-plus-one') return Math.floor(hd / 2) + 1;
  if (method === 'average') return Math.ceil((hd + 1) / 2);
  return Math.floor(hd / 2) + 1;
}

export interface CharacterWizardOptions {
  mode: 'create' | 'edit';
  initialChar?: Pf1eCharacter;
  campaigns?: CampaignSummary[];
  defaultCampaignId?: number | null;
  onSaved?: (char: Pf1eCharacter) => void;
}

export function closeAllCharacterWizards(): void {
  document.querySelectorAll('.char-wizard-win').forEach((el) => el.remove());
}

export function openCharacterWizard(opts: CharacterWizardOptions): void {
  closeAllCharacterWizards();
  const isGmOrAdmin =
    Boolean(runtime.currentUser?.isAdmin) || runtime.currentUser?.role === 'gm';

  const draft: Pf1eCharacter = opts.initialChar
    ? structuredClone(opts.initialChar)
    : ({
        id: 0,
        ownerId: runtime.currentUser?.id ?? null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...createBlankCharacterPayload('pc', 'New Character'),
      } as Pf1eCharacter);

  if (!draft.creationRules) {
    draft.creationRules = defaultCreationRules();
  }
  if (!draft.gmOverrides) {
    draft.gmOverrides = {};
  }
  if (!draft.bio) draft.bio = {};
  if (!draft.bio.money) {
    draft.bio.money = {
      pp: 0,
      gp: draft.creationRules.startingGold ?? 150,
      sp: 0,
      cp: 0,
    };
  }

  let targetCampaignId: number | null =
    opts.defaultCampaignId !== undefined
      ? opts.defaultCampaignId
      : runtime.currentUser?.campaignId ?? null;

  let anyBonusTarget: AbilityKey = 'str';
  let selectedRaceItem: Pf1eCatalogItem | null = null;
  let sourcesData: Pf1eCatalogSources | null = null;
  const catalogCache = new Map<string, Pf1eCatalogItem[]>();
  const availableCampaigns: CampaignSummary[] = opts.campaigns ?? [];

  const tabs = isGmOrAdmin
    ? [
        'Configure',
        'Race & Bio',
        'Classes',
        'Abilities',
        'Skills',
        'Feats & Traits',
        'Spells & Gear',
        'GM Overrides',
      ]
    : [
        'Configure',
        'Race & Bio',
        'Classes',
        'Abilities',
        'Skills',
        'Feats & Traits',
        'Spells & Gear',
      ];

  const win = createFloatingWindow({
    title:
      opts.mode === 'create'
        ? 'Character Creation Wizard'
        : `Edit Wizard — ${draft.name}`,
    x: Math.max(20, Math.round((window.innerWidth - 960) / 2)),
    y: Math.max(20, Math.round((window.innerHeight - 660) / 2)),
    w: Math.min(960, window.innerWidth - 40),
    h: Math.min(660, window.innerHeight - 40),
    tabs,
    rotatable: true,
    pinnable: true,
    collapsible: true,
    closable: true,
    defaultCollapsed: false,
    resizable: true,
    onClose: () => {
      win.win.remove();
    },
  });
  win.win.classList.add('char-wizard-win');
  win.state.activeTab = opts.mode === 'create' ? 'Configure' : 'Race & Bio';
  win.setOpen(true);
  win.win.style.zIndex = '1200';

  const titleEl = win.win.querySelector('.floating-win-title') as HTMLElement;

  // Live summary strip inserted right under tabs
  const summaryBar = document.createElement('div');
  summaryBar.className = 'wiz-summary-bar';
  win.win.insertBefore(summaryBar, win.body);

  // Footer navigation + Save / Save As
  const footer = document.createElement('div');
  footer.className = 'wiz-footer';
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'mini-btn';
  backBtn.textContent = '◀ Back';

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'mini-btn';
  nextBtn.textContent = 'Next ▶';

  const statusMsg = document.createElement('span');
  statusMsg.className = 'vtt-status-text';
  statusMsg.style.flex = '1';

  const saveAsBtn = document.createElement('button');
  saveAsBtn.type = 'button';
  saveAsBtn.className = 'vtt-bar-btn';
  saveAsBtn.textContent = 'Save As';
  saveAsBtn.style.display = opts.mode === 'edit' ? '' : 'none';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'vtt-bar-btn active';
  saveBtn.textContent = opts.mode === 'create' ? 'Create Character' : 'Save Changes';

  footer.append(backBtn, nextBtn, statusMsg, saveAsBtn, saveBtn);
  win.win.appendChild(footer);

  function getCatalogFilters(q = '', limit = 300) {
    const r = draft.creationRules!;
    return {
      q: q || undefined,
      publishers: r.publishers.length > 0 ? r.publishers : undefined,
      includeBooks: r.includeBooks.length > 0 ? r.includeBooks : undefined,
      excludeBooks: r.excludeBooks.length > 0 ? r.excludeBooks : undefined,
      excludeTags: r.excludeTags.length > 0 ? r.excludeTags : undefined,
      limit,
    };
  }

  async function fetchCatalog(
    kind: string,
    q = '',
    limit = 300
  ): Promise<Pf1eCatalogItem[]> {
    const f = getCatalogFilters(q, limit);
    const cacheKey = `${kind}|${JSON.stringify(f)}`;
    const hit = catalogCache.get(cacheKey);
    if (hit) return hit;
    const { items } = await api.getPf1eCatalog(kind, f);
    catalogCache.set(cacheKey, items);
    return items;
  }

  function recalcHpFromClasses(forceReroll = false): void {
    const rules = draft.creationRules!;
    const method = rules.hpMethod ?? 'max';
    if (method === 'manual') return;
    const calc = calculateCharacterStats(draft);
    const existingRolls = Array.isArray(rules.hpRolls) ? [...rules.hpRolls] : [];
    const nextRolls: number[] = [];
    let total = 0;
    let levelIdx = 0;
    for (const c of draft.classes) {
      const hd = c.hd || 8;
      for (let i = 0; i < c.level; i++) {
        const isFirst = levelIdx === 0;
        let dieResult: number;
        if (method === 'max-first-min-5') {
          if (isFirst) {
            dieResult = hd;
          } else if (
            !forceReroll &&
            typeof existingRolls[levelIdx] === 'number' &&
            Number.isFinite(existingRolls[levelIdx])
          ) {
            dieResult = Math.min(hd, Math.max(5, existingRolls[levelIdx]));
          } else {
            dieResult = rollHpWithMin(hd, 5);
          }
          nextRolls.push(dieResult);
        } else {
          dieResult = hpPerLevel(hd, method, isFirst);
        }
        total += Math.max(1, dieResult + calc.abilities.con.mod);
        levelIdx++;
      }
    }
    if (method === 'max-first-min-5') {
      rules.hpRolls = nextRolls;
    }
    if (total > 0) {
      draft.hp.max = total;
      draft.hp.current = total;
    }
  }

  function renderSummaryBar(): void {
    const calc = calculateCharacterStats(draft);
    const hpMax =
      typeof draft.gmOverrides?.hpMax === 'number'
        ? draft.gmOverrides.hpMax
        : draft.hp.max;
    const clsStr =
      draft.classes.map((c) => `${c.name} ${c.level}`).join(' / ') || 'No Class';
    const pbSpent = calcPointBuySpent(draft.abilities.base);
    const pbBudget = draft.creationRules?.pointBuyBudget ?? 20;
    const featSlots =
      1 +
      Math.floor(Math.max(1, calc.totalLevel) / 2) +
      (draft.race.toLowerCase().includes('human') ? 1 : 0);
    const traitSlots = draft.creationRules?.maxTraits ?? 2;

    titleEl.textContent =
      opts.mode === 'create'
        ? `⠿ Creation Wizard — ${draft.name || 'New Character'}`
        : `⠿ Edit Wizard — ${draft.name}`;

    summaryBar.textContent = '';
    const chips: Array<[string, string, boolean?]> = [
      ['Hero', `${draft.name || 'Unnamed'} (${draft.race || '—'}, ${clsStr})`],
      ['HP', String(hpMax)],
      ['AC', String(calc.ac.total)],
      ['BAB', formatSigned(calc.bab)],
      [
        'Saves',
        `F ${formatSigned(calc.saves.fort)} / R ${formatSigned(calc.saves.ref)} / W ${formatSigned(calc.saves.will)}`,
      ],
      [
        'PB',
        `${pbSpent}/${pbBudget}`,
        draft.creationRules?.abilityMethod === 'point-buy' && pbSpent > pbBudget,
      ],
      ['Feats', `${draft.feats.length}/${featSlots}`],
      ['Traits', `${draft.traits.length}/${traitSlots}`],
    ];
    for (const [k, v, warn] of chips) {
      const sp = document.createElement('span');
      sp.className = 'wiz-stat-chip';
      if (warn) sp.classList.add('warn');
      sp.textContent = `${k}: ${v}`;
      summaryBar.appendChild(sp);
    }
  }

  // --- Tab 1: Configure ---
  function renderConfigureTab(): void {
    const pane = win.tabPanes['Configure'];
    pane.textContent = '';
    const rules = draft.creationRules!;

    const grid = document.createElement('div');
    grid.className = 'wiz-grid-2';

    // Left: Creation Rules
    const rulesCard = document.createElement('div');
    rulesCard.className = 'lobby-subcard';
    const rTitle = document.createElement('div');
    rTitle.className = 'wiz-section-title';
    rTitle.textContent = 'Creation Rules';
    rulesCard.appendChild(rTitle);

    const addRow = (label: string, el: HTMLElement) => {
      const row = document.createElement('div');
      row.className = 'panel-row';
      row.style.justifyContent = 'space-between';
      const lbl = document.createElement('span');
      lbl.className = 'panel-label';
      lbl.textContent = label;
      row.append(lbl, el);
      rulesCard.appendChild(row);
    };

    const abilSel = document.createElement('select');
    abilSel.className = 'vtt-select';
    abilSel.style.width = '170px';
    for (const [v, l] of [
      ['point-buy', 'Point Buy'],
      ['standard-array', 'Standard Array'],
      ['roll-4d6', 'Roll 4d6 Drop Lowest'],
      ['manual', 'Manual Entry'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      abilSel.appendChild(o);
    }
    abilSel.value = rules.abilityMethod;
    abilSel.addEventListener('change', () => {
      rules.abilityMethod = abilSel.value as Pf1eCreationRulesConfig['abilityMethod'];
      renderAbilitiesTab();
      renderSummaryBar();
    });
    addRow('Ability Method', abilSel);

    const pbWrap = document.createElement('div');
    pbWrap.className = 'panel-row';
    const pbInput = document.createElement('input');
    pbInput.type = 'number';
    pbInput.className = 'vtt-input';
    pbInput.style.width = '72px';
    pbInput.value = String(rules.pointBuyBudget);
    pbInput.addEventListener('change', () => {
      rules.pointBuyBudget = Math.max(5, Math.min(100, Number(pbInput.value) || 20));
      renderAbilitiesTab();
      renderSummaryBar();
    });
    for (const preset of [10, 15, 20, 25]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-btn mini-btn-xs';
      if (rules.pointBuyBudget === preset) b.classList.add('active');
      b.textContent = String(preset);
      b.addEventListener('click', () => {
        rules.pointBuyBudget = preset;
        renderConfigureTab();
        renderAbilitiesTab();
        renderSummaryBar();
      });
      pbWrap.appendChild(b);
    }
    pbWrap.prepend(pbInput);
    addRow('Point Buy Budget', pbWrap);

    const hpWrap = document.createElement('div');
    hpWrap.className = 'panel-row';
    const hpSel = document.createElement('select');
    hpSel.className = 'vtt-select';
    hpSel.style.width = '185px';
    for (const [v, l] of [
      ['max', 'Max HP per Level'],
      ['max-first-min-5', 'Max at 1st, Min 5 After'],
      ['half-plus-one', 'Half + 1 (Standard)'],
      ['average', 'Average HD'],
      ['manual', 'Manual HP'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      hpSel.appendChild(o);
    }
    hpSel.value = rules.hpMethod;
    hpSel.addEventListener('change', () => {
      rules.hpMethod = hpSel.value as Pf1eCreationRulesConfig['hpMethod'];
      recalcHpFromClasses(rules.hpMethod === 'max-first-min-5');
      renderConfigureTab();
      renderSummaryBar();
    });
    hpWrap.appendChild(hpSel);
    if (rules.hpMethod === 'max-first-min-5') {
      const rerollBtn = document.createElement('button');
      rerollBtn.type = 'button';
      rerollBtn.className = 'mini-btn mini-btn-xs';
      rerollBtn.textContent = '🎲';
      rerollBtn.title = 'Re-roll HP (Max at 1st, minimum 5 after)';
      rerollBtn.addEventListener('click', () => {
        recalcHpFromClasses(true);
        renderSummaryBar();
      });
      hpWrap.appendChild(rerollBtn);
    }
    addRow('HP Progression', hpWrap);

    const traitsIn = document.createElement('input');
    traitsIn.type = 'number';
    traitsIn.className = 'vtt-input';
    traitsIn.style.width = '80px';
    traitsIn.min = '0';
    traitsIn.max = '6';
    traitsIn.value = String(rules.maxTraits);
    traitsIn.addEventListener('change', () => {
      rules.maxTraits = Math.max(0, Math.min(6, Number(traitsIn.value) || 0));
      renderSummaryBar();
    });
    addRow('Max Traits', traitsIn);

    const goldIn = document.createElement('input');
    goldIn.type = 'number';
    goldIn.className = 'vtt-input';
    goldIn.style.width = '100px';
    goldIn.value = String(rules.startingGold);
    goldIn.addEventListener('change', () => {
      rules.startingGold = Math.max(0, Number(goldIn.value) || 0);
      if (opts.mode === 'create' && draft.bio?.money) {
        draft.bio.money.gp = rules.startingGold;
      }
    });
    addRow('Starting Gold (gp)', goldIn);

    if (opts.mode === 'create') {
      const destSel = document.createElement('select');
      destSel.className = 'vtt-select';
      destSel.style.width = '190px';
      const lobbyOpt = document.createElement('option');
      lobbyOpt.value = '';
      lobbyOpt.textContent = 'Lobby Vault Only';
      destSel.appendChild(lobbyOpt);
      for (const c of availableCampaigns) {
        const o = document.createElement('option');
        o.value = String(c.id);
        o.textContent = `Lobby + ${c.name}`;
        destSel.appendChild(o);
      }
      destSel.value = targetCampaignId ? String(targetCampaignId) : '';
      destSel.addEventListener('change', () => {
        targetCampaignId = destSel.value ? Number(destSel.value) : null;
      });
      addRow('Save Destination', destSel);
    }

    // Right: Source Book & Tag Filtering
    const srcCard = document.createElement('div');
    srcCard.className = 'lobby-subcard';
    const sTitle = document.createElement('div');
    sTitle.className = 'wiz-section-title';
    sTitle.textContent = 'Allowed Content (Publisher / Book / Tag)';
    srcCard.appendChild(sTitle);

    const pubRow = document.createElement('div');
    pubRow.className = 'panel-row';
    pubRow.style.flexWrap = 'wrap';
    for (const pub of ['Paizo', '3PP', 'Custom']) {
      const lbl = document.createElement('label');
      lbl.className = 'token-control-player-row';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = rules.publishers.includes(pub);
      chk.addEventListener('change', () => {
        const set = new Set(rules.publishers);
        if (chk.checked) set.add(pub);
        else set.delete(pub);
        rules.publishers = Array.from(set);
        catalogCache.clear();
        void refreshAllCatalogTabs();
      });
      lbl.append(chk, document.createTextNode(pub));
      pubRow.appendChild(lbl);
    }
    srcCard.appendChild(pubRow);

    const bookSearch = document.createElement('input');
    bookSearch.type = 'text';
    bookSearch.className = 'vtt-input';
    bookSearch.placeholder = 'Filter source books...';
    srcCard.appendChild(bookSearch);

    const bookList = document.createElement('div');
    bookList.className = 'wiz-scroll-list';
    bookList.style.maxHeight = '210px';
    srcCard.appendChild(bookList);

    const renderBooks = () => {
      bookList.textContent = '';
      if (!sourcesData) {
        bookList.textContent = 'Loading source books...';
        return;
      }
      const q = bookSearch.value.trim().toLowerCase();
      const books = sourcesData.sourceBooks.filter(
        (b) => !q || b.name.toLowerCase().includes(q)
      );
      for (const b of books) {
        const row = document.createElement('label');
        row.className = 'token-control-player-row';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = !rules.excludeBooks.includes(b.name);
        chk.addEventListener('change', () => {
          const ex = new Set(rules.excludeBooks);
          if (chk.checked) ex.delete(b.name);
          else ex.add(b.name);
          rules.excludeBooks = Array.from(ex);
          catalogCache.clear();
          void refreshAllCatalogTabs();
        });
        const nameSpan = document.createElement('span');
        nameSpan.className = 'token-control-player-name';
        nameSpan.textContent = b.name;
        const cntSpan = document.createElement('span');
        cntSpan.className = 'token-control-player-user';
        cntSpan.textContent = `${b.count}`;
        row.append(chk, nameSpan, cntSpan);
        bookList.appendChild(row);
      }
    };
    bookSearch.addEventListener('input', renderBooks);
    renderBooks();

    // Tag exclusions
    const tagRow = document.createElement('div');
    tagRow.className = 'panel-row';
    tagRow.style.flexWrap = 'wrap';
    tagRow.style.gap = '4px';
    const tagLbl = document.createElement('span');
    tagLbl.className = 'panel-label';
    tagLbl.textContent = 'Exclude tags:';
    tagRow.appendChild(tagLbl);
    for (const tag of ['3pp', 'prestige-class', 'npc-class', 'monster', 'archetype']) {
      const tb = document.createElement('button');
      tb.type = 'button';
      tb.className = 'mini-btn mini-btn-xs';
      if (rules.excludeTags.includes(tag)) tb.classList.add('active');
      tb.textContent = tag;
      tb.addEventListener('click', () => {
        const set = new Set(rules.excludeTags);
        if (set.has(tag)) set.delete(tag);
        else set.add(tag);
        rules.excludeTags = Array.from(set);
        catalogCache.clear();
        renderConfigureTab();
        void refreshAllCatalogTabs();
      });
      tagRow.appendChild(tb);
    }
    srcCard.appendChild(tagRow);

    grid.append(rulesCard, srcCard);
    pane.appendChild(grid);
  }

  // --- Tab 2: Race & Bio ---
  async function renderRaceTab(): Promise<void> {
    const pane = win.tabPanes['Race & Bio'];
    pane.textContent = '';

    const grid = document.createElement('div');
    grid.className = 'wiz-grid-2';

    const bioCard = document.createElement('div');
    bioCard.className = 'lobby-subcard';
    const bTitle = document.createElement('div');
    bTitle.className = 'wiz-section-title';
    bTitle.textContent = 'Identity & Background';
    bioCard.appendChild(bTitle);

    const addField = (label: string, el: HTMLElement) => {
      const row = document.createElement('div');
      row.className = 'panel-row';
      row.style.justifyContent = 'space-between';
      const l = document.createElement('span');
      l.className = 'panel-label';
      l.textContent = label;
      row.append(l, el);
      bioCard.appendChild(row);
    };

    const nameIn = document.createElement('input');
    nameIn.type = 'text';
    nameIn.className = 'vtt-input';
    nameIn.style.width = '220px';
    nameIn.value = draft.name;
    nameIn.addEventListener('input', () => {
      draft.name = nameIn.value;
      renderSummaryBar();
    });
    addField('Name', nameIn);

    if (isGmOrAdmin) {
      const catSel = document.createElement('select');
      catSel.className = 'vtt-select';
      catSel.style.width = '220px';
      const cats: CharacterCategory[] =
        draft.category === 'mob' ? ['pc', 'npc', 'mob'] : ['pc', 'npc'];
      for (const c of cats) {
        const o = document.createElement('option');
        o.value = c;
        o.textContent = c.toUpperCase();
        catSel.appendChild(o);
      }
      catSel.value = draft.category;
      catSel.addEventListener('change', () => {
        draft.category = catSel.value as CharacterCategory;
      });
      addField('Category', catSel);
    }

    const alignSel = document.createElement('select');
    alignSel.className = 'vtt-select';
    alignSel.style.width = '220px';
    for (const a of ALIGNMENTS) {
      const o = document.createElement('option');
      o.value = a;
      o.textContent = a;
      alignSel.appendChild(o);
    }
    alignSel.value = ALIGNMENTS.includes(draft.alignment) ? draft.alignment : 'Neutral';
    alignSel.addEventListener('change', () => {
      draft.alignment = alignSel.value;
    });
    addField('Alignment', alignSel);

    const sizeSel = document.createElement('select');
    sizeSel.className = 'vtt-select';
    sizeSel.style.width = '220px';
    for (const sz of PF1E_SIZES) {
      const o = document.createElement('option');
      o.value = sz;
      o.textContent = sz;
      sizeSel.appendChild(o);
    }
    sizeSel.value = draft.size;
    sizeSel.addEventListener('change', () => {
      draft.size = sizeSel.value as Pf1eSize;
      renderSummaryBar();
    });
    addField('Size', sizeSel);

    const deityIn = document.createElement('input');
    deityIn.type = 'text';
    deityIn.className = 'vtt-input';
    deityIn.style.width = '220px';
    deityIn.value = draft.bio?.deity ?? '';
    deityIn.addEventListener('input', () => {
      if (!draft.bio) draft.bio = {};
      draft.bio.deity = deityIn.value;
    });
    addField('Deity', deityIn);

    const langIn = document.createElement('input');
    langIn.type = 'text';
    langIn.className = 'vtt-input';
    langIn.style.width = '220px';
    langIn.value = draft.languages;
    langIn.addEventListener('input', () => {
      draft.languages = langIn.value;
    });
    addField('Languages', langIn);

    // Right: Race Picker populated from Codex
    const raceCard = document.createElement('div');
    raceCard.className = 'lobby-subcard';
    const rTitle = document.createElement('div');
    rTitle.className = 'wiz-section-title';
    rTitle.textContent = 'Race Selection (Populated from Codex)';
    raceCard.appendChild(rTitle);

    const raceSel = document.createElement('select');
    raceSel.className = 'vtt-select';
    const loadingOpt = document.createElement('option');
    loadingOpt.textContent = 'Loading races...';
    raceSel.appendChild(loadingOpt);
    raceCard.appendChild(raceSel);

    const anyBonusRow = document.createElement('div');
    anyBonusRow.className = 'panel-row';
    anyBonusRow.style.display = 'none';
    const anyLbl = document.createElement('span');
    anyLbl.className = 'panel-label';
    anyLbl.textContent = 'Racial +2 Ability Bonus:';
    const anySel = document.createElement('select');
    anySel.className = 'vtt-select';
    anySel.style.width = '100px';
    for (const k of ABIL_KEYS) {
      const o = document.createElement('option');
      o.value = k;
      o.textContent = ABIL_LABELS[k];
      anySel.appendChild(o);
    }
    anySel.value = anyBonusTarget;
    anyBonusRow.append(anyLbl, anySel);
    raceCard.appendChild(anyBonusRow);

    const racePreview = document.createElement('div');
    racePreview.className = 'vtt-status-text';
    racePreview.style.marginTop = '6px';
    raceCard.appendChild(racePreview);

    const applyRace = (item: Pf1eCatalogItem | null) => {
      selectedRaceItem = item;
      if (!item) return;
      const st = item.structured as {
        abilityMods?: Record<string, number>;
        anyAbilityBonus?: number;
        size?: Pf1eSize;
        baseSpeedFt?: number;
        senses?: string[];
        languages?: string;
      };
      draft.race = item.title;
      for (const k of ABIL_KEYS) {
        draft.abilities.racial[k] = Number(st.abilityMods?.[k] ?? 0);
      }
      if (st.anyAbilityBonus) {
        draft.abilities.racial[anyBonusTarget] += st.anyAbilityBonus;
        anyBonusRow.style.display = 'flex';
      } else {
        anyBonusRow.style.display = 'none';
      }
      if (st.size) {
        draft.size = st.size;
        sizeSel.value = st.size;
      }
      if (st.baseSpeedFt) draft.speedFt = st.baseSpeedFt;
      if (Array.isArray(st.senses)) draft.senses = [...st.senses];
      if (st.languages) {
        draft.languages = st.languages;
        langIn.value = st.languages;
      }
      racePreview.textContent = `${item.title} (${item.sourceBook || item.publisher}) — Speed: ${draft.speedFt} ft., Size: ${draft.size}${draft.senses.length ? `, Senses: ${draft.senses.join(', ')}` : ''}`;
      renderAbilitiesTab();
      renderSummaryBar();
    };

    anySel.addEventListener('change', () => {
      anyBonusTarget = anySel.value as AbilityKey;
      if (selectedRaceItem) applyRace(selectedRaceItem);
    });

    grid.append(bioCard, raceCard);
    pane.appendChild(grid);

    const races = await fetchCatalog('race', '', 400);
    raceSel.textContent = '';
    const customOpt = document.createElement('option');
    customOpt.value = '';
    customOpt.textContent = `-- Keep Current (${draft.race || 'Custom'}) --`;
    raceSel.appendChild(customOpt);
    for (const r of races) {
      const o = document.createElement('option');
      o.value = String(r.id);
      o.textContent = `${r.title} (${r.sourceBook || r.publisher})`;
      raceSel.appendChild(o);
    }
    const matched = races.find(
      (r) =>
        r.title.toLowerCase() === draft.race.toLowerCase() ||
        r.title.toLowerCase().replace(/s$/, '') === draft.race.toLowerCase()
    );
    if (matched) {
      raceSel.value = String(matched.id);
      selectedRaceItem = matched;
      const st = matched.structured as { anyAbilityBonus?: number };
      anyBonusRow.style.display = st.anyAbilityBonus ? 'flex' : 'none';
      racePreview.textContent = `${matched.title} (${matched.sourceBook || matched.publisher})`;
    }
    raceSel.addEventListener('change', () => {
      const id = Number(raceSel.value);
      const found = races.find((r) => r.id === id) ?? null;
      if (found) applyRace(found);
    });
  }

  // --- Tab 3: Classes & Archetypes ---
  async function renderClassesTab(): Promise<void> {
    const pane = win.tabPanes['Classes'];
    pane.textContent = '';

    const grid = document.createElement('div');
    grid.className = 'wiz-grid-2';

    const leftCard = document.createElement('div');
    leftCard.className = 'lobby-subcard';
    const lTitle = document.createElement('div');
    lTitle.className = 'wiz-section-title';
    lTitle.textContent = 'Classes & Level Progression';
    leftCard.appendChild(lTitle);

    const addRow = document.createElement('div');
    addRow.className = 'panel-row';
    const classSel = document.createElement('select');
    classSel.className = 'vtt-select';
    classSel.style.flex = '1';
    const addClassBtn = document.createElement('button');
    addClassBtn.type = 'button';
    addClassBtn.className = 'mini-btn';
    addClassBtn.textContent = '+ Add Class';
    addRow.append(classSel, addClassBtn);
    leftCard.appendChild(addRow);

    const classList = document.createElement('div');
    classList.className = 'vtt-list';
    leftCard.appendChild(classList);

    const renderAssignedClasses = () => {
      classList.textContent = '';
      if (draft.classes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'vtt-status-text';
        empty.textContent = 'No classes added yet. Select a class above and click + Add Class.';
        classList.appendChild(empty);
        return;
      }
      draft.classes.forEach((cls, idx) => {
        const row = document.createElement('div');
        row.className = 'vtt-list-item';
        const info = document.createElement('span');
        info.textContent = `${cls.name} — Level ${cls.level} (d${cls.hd}, BAB ${cls.babProgression})`;
        const acts = document.createElement('div');
        acts.className = 'panel-row';

        const minusBtn = document.createElement('button');
        minusBtn.type = 'button';
        minusBtn.className = 'mini-btn';
        minusBtn.textContent = '−';
        minusBtn.addEventListener('click', () => {
          if (cls.level > 1) cls.level--;
          else draft.classes.splice(idx, 1);
          recalcHpFromClasses();
          syncClassSkills(draft);
          renderAssignedClasses();
          renderSkillsTab();
          renderSummaryBar();
        });

        const plusBtn = document.createElement('button');
        plusBtn.type = 'button';
        plusBtn.className = 'mini-btn';
        plusBtn.textContent = '+1 Lvl';
        plusBtn.addEventListener('click', () => {
          cls.level = Math.min(20, cls.level + 1);
          recalcHpFromClasses();
          syncClassSkills(draft);
          renderAssignedClasses();
          renderSkillsTab();
          renderSummaryBar();
        });

        acts.append(minusBtn, plusBtn);
        row.append(info, acts);
        classList.appendChild(row);
      });
    };
    renderAssignedClasses();

    // Right: Archetypes Browser
    const rightCard = document.createElement('div');
    rightCard.className = 'lobby-subcard';
    const rTitle = document.createElement('div');
    rTitle.className = 'wiz-section-title';
    rTitle.textContent = 'Archetypes (Filtered by Source Books)';
    rightCard.appendChild(rTitle);

    const archSearch = document.createElement('input');
    archSearch.type = 'text';
    archSearch.className = 'vtt-input';
    archSearch.placeholder = 'Search archetypes...';
    rightCard.appendChild(archSearch);

    const archList = document.createElement('div');
    archList.className = 'wiz-scroll-list';
    rightCard.appendChild(archList);

    grid.append(leftCard, rightCard);
    pane.appendChild(grid);

    const classes = await fetchCatalog('class', '', 200);
    classSel.textContent = '';
    for (const c of classes) {
      const o = document.createElement('option');
      o.value = String(c.id);
      o.textContent = `${c.title} (${c.sourceBook || c.publisher})`;
      classSel.appendChild(o);
    }

    addClassBtn.addEventListener('click', () => {
      const id = Number(classSel.value);
      const found = classes.find((c) => c.id === id);
      if (!found) return;
      const st = found.structured as {
        hitDie?: string;
        babProgression?: string;
      };
      const existing = draft.classes.find(
        (c) => c.name.toLowerCase() === found.title.toLowerCase()
      );
      if (existing) {
        existing.level = Math.min(20, existing.level + 1);
      } else {
        const hdNum = Number((st.hitDie || 'd8').replace(/\D/g, '')) || 8;
        const babProg: 'full' | '3/4' | '1/2' =
          st.babProgression === 'full'
            ? 'full'
            : st.babProgression === 'half'
              ? '1/2'
              : '3/4';
        draft.classes.push({
          name: found.title,
          level: 1,
          hd: hdNum,
          babProgression: babProg,
          fortGood: hdNum >= 10,
          refGood: /rogue|ranger|bard|monk|gunslinger|swashbuckler|slayer/i.test(found.title),
          willGood: hdNum <= 8,
        });
      }
      recalcHpFromClasses();
      syncClassSkills(draft);
      renderAssignedClasses();
      renderSkillsTab();
      renderSummaryBar();
    });

    const loadArchetypes = async () => {
      const items = await fetchCatalog('archetype', archSearch.value.trim(), 80);
      archList.textContent = '';
      for (const a of items) {
        const row = document.createElement('div');
        row.className = 'vtt-list-item';
        const lbl = document.createElement('span');
        lbl.className = 'u-truncate';
        const pCls = String(a.structured.parentClass || '');
        lbl.textContent = `${a.title}${pCls ? ` (${pCls})` : ''}`;
        lbl.title = `${a.title} — ${a.sourceBook || a.publisher}`;
        const addA = document.createElement('button');
        addA.type = 'button';
        addA.className = 'mini-btn';
        addA.textContent = '+ Add';
        addA.addEventListener('click', () => {
          if (!draft.specialAbilities.some((s) => s.name === a.title)) {
            draft.specialAbilities.push({
              id: `wiz-arch-${a.id}`,
              name: a.title,
              kind: 'special',
              ruleId: a.id,
              summary: `Archetype (${a.sourceBook || a.publisher})`,
            });
            statusMsg.textContent = `Added archetype: ${a.title}`;
          }
        });
        row.append(lbl, addA);
        archList.appendChild(row);
      }
    };
    archSearch.addEventListener('input', () => void loadArchetypes());
    void loadArchetypes();
  }

  // --- Tab 4: Abilities ---
  function renderAbilitiesTab(): void {
    const pane = win.tabPanes['Abilities'];
    pane.textContent = '';
    const rules = draft.creationRules!;
    const calc = calculateCharacterStats(draft);

    const topRow = document.createElement('div');
    topRow.className = 'panel-row';
    topRow.style.justifyContent = 'space-between';
    topRow.style.marginBottom = '8px';

    const modeInfo = document.createElement('span');
    modeInfo.className = 'wiz-section-title';
    const spent = calcPointBuySpent(draft.abilities.base);
    modeInfo.textContent =
      rules.abilityMethod === 'point-buy'
        ? `Point Buy: ${spent} / ${rules.pointBuyBudget} pts spent`
        : `Ability Method: ${rules.abilityMethod}`;
    topRow.appendChild(modeInfo);

    const helperBtns = document.createElement('div');
    helperBtns.className = 'panel-row';
    if (rules.abilityMethod === 'standard-array') {
      const applyArr = document.createElement('button');
      applyArr.type = 'button';
      applyArr.className = 'mini-btn';
      applyArr.textContent = 'Apply Standard Array (15,14,13,12,10,8)';
      applyArr.addEventListener('click', () => {
        ABIL_KEYS.forEach((k, i) => {
          draft.abilities.base[k] = STANDARD_ARRAY[i];
        });
        recalcHpFromClasses();
        renderAbilitiesTab();
        renderSummaryBar();
      });
      helperBtns.appendChild(applyArr);
    }
    if (rules.abilityMethod === 'roll-4d6') {
      const rollBtn = document.createElement('button');
      rollBtn.type = 'button';
      rollBtn.className = 'mini-btn';
      rollBtn.textContent = '🎲 Roll 4d6 Drop Lowest';
      rollBtn.addEventListener('click', () => {
        for (const k of ABIL_KEYS) {
          draft.abilities.base[k] = roll4d6DropLowest();
        }
        recalcHpFromClasses();
        renderAbilitiesTab();
        renderSummaryBar();
      });
      helperBtns.appendChild(rollBtn);
    }
    topRow.appendChild(helperBtns);
    pane.appendChild(topRow);

    const table = document.createElement('div');
    table.className = 'vtt-list';

    for (const k of ABIL_KEYS) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';

      const lbl = document.createElement('strong');
      lbl.style.width = '48px';
      lbl.textContent = ABIL_LABELS[k];

      const baseWrap = document.createElement('div');
      baseWrap.className = 'panel-row';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'mini-btn';
      minus.textContent = '−';
      const baseIn = document.createElement('input');
      baseIn.type = 'number';
      baseIn.className = 'vtt-input';
      baseIn.style.width = '58px';
      baseIn.value = String(draft.abilities.base[k]);
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'mini-btn';
      plus.textContent = '+';

      const setBase = (next: number) => {
        const min = rules.abilityMethod === 'point-buy' ? 7 : 1;
        const max = rules.abilityMethod === 'point-buy' ? 18 : 50;
        draft.abilities.base[k] = Math.max(min, Math.min(max, next));
        recalcHpFromClasses();
        renderAbilitiesTab();
        renderSkillsTab();
        renderSummaryBar();
      };
      minus.addEventListener('click', () => setBase(draft.abilities.base[k] - 1));
      plus.addEventListener('click', () => setBase(draft.abilities.base[k] + 1));
      baseIn.addEventListener('change', () => setBase(Number(baseIn.value) || 10));
      baseWrap.append(minus, baseIn, plus);

      const breakdown = document.createElement('span');
      breakdown.className = 'vtt-status-text';
      const pbCost = PF1E_POINT_BUY_COST[draft.abilities.base[k]];
      breakdown.textContent = `Racial ${formatSigned(draft.abilities.racial[k])} | Enh ${formatSigned(draft.abilities.enhancement[k])} | Misc ${formatSigned(draft.abilities.misc[k])}${rules.abilityMethod === 'point-buy' && pbCost !== undefined ? ` | Cost ${pbCost}pt` : ''}`;

      const totalBadge = document.createElement('span');
      totalBadge.className = 'vtt-badge';
      totalBadge.textContent = `${calc.abilities[k].total} (${formatSigned(calc.abilities[k].mod)})`;

      row.append(lbl, baseWrap, breakdown, totalBadge);
      table.appendChild(row);
    }

    pane.appendChild(table);
  }

  // --- Tab 5: Skills ---
  function renderSkillsTab(): void {
    const pane = win.tabPanes['Skills'];
    pane.textContent = '';
    const calc = calculateCharacterStats(draft);
    const totalSpent = draft.skills.reduce((s, sk) => s + (sk.ranks || 0), 0);

    const hdr = document.createElement('div');
    hdr.className = 'panel-row';
    hdr.style.justifyContent = 'space-between';
    hdr.style.marginBottom = '6px';
    const info = document.createElement('span');
    info.className = 'wiz-section-title';
    info.textContent = `Skills — Ranks Spent: ${totalSpent} (Max rank per skill: ${Math.max(1, calc.totalLevel)})`;
    hdr.appendChild(info);
    pane.appendChild(hdr);

    const list = document.createElement('div');
    list.className = 'wiz-scroll-list';
    list.style.maxHeight = '420px';

    for (let i = 0; i < draft.skills.length; i++) {
      const sk = draft.skills[i];
      const skCalc = calc.skills[i];
      const row = document.createElement('div');
      row.className = 'vtt-list-item';

      const csChk = document.createElement('input');
      csChk.type = 'checkbox';
      csChk.checked = sk.classSkill;
      csChk.title = 'Class Skill (+3 when trained)';
      csChk.addEventListener('change', () => {
        sk.classSkill = csChk.checked;
        renderSkillsTab();
      });

      const nameEl = document.createElement('span');
      nameEl.style.flex = '1';
      nameEl.textContent = `${sk.name} (${ABIL_LABELS[sk.ability]})`;

      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'mini-btn';
      minus.textContent = '−';
      minus.addEventListener('click', () => {
        sk.ranks = Math.max(0, sk.ranks - 1);
        renderSkillsTab();
      });

      const ranksSpan = document.createElement('span');
      ranksSpan.style.minWidth = '28px';
      ranksSpan.style.textAlign = 'center';
      ranksSpan.textContent = String(sk.ranks);

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'mini-btn';
      plus.textContent = '+';
      plus.addEventListener('click', () => {
        const cap = draft.gmOverrides?.ignorePrereqs
          ? 99
          : Math.max(1, calc.totalLevel);
        sk.ranks = Math.min(cap, sk.ranks + 1);
        renderSkillsTab();
      });

      const tot = document.createElement('span');
      tot.className = 'vtt-badge';
      tot.textContent = formatSigned(skCalc.total);

      row.append(csChk, nameEl, minus, ranksSpan, plus, tot);
      list.appendChild(row);
    }
    pane.appendChild(list);
  }

  // --- Tab 6: Feats & Traits ---
  async function renderFeatsTraitsTab(): Promise<void> {
    const pane = win.tabPanes['Feats & Traits'];
    pane.textContent = '';

    const grid = document.createElement('div');
    grid.className = 'wiz-grid-2';

    const buildCatalogColumn = (
      title: string,
      kind: 'feat' | 'trait',
      targetList: typeof draft.feats
    ) => {
      const card = document.createElement('div');
      card.className = 'lobby-subcard';
      const tEl = document.createElement('div');
      tEl.className = 'wiz-section-title';
      tEl.textContent = title;
      card.appendChild(tEl);

      const pickedBox = document.createElement('div');
      pickedBox.className = 'vtt-list';
      pickedBox.style.marginBottom = '6px';
      card.appendChild(pickedBox);

      const renderPicked = () => {
        pickedBox.textContent = '';
        for (let i = 0; i < targetList.length; i++) {
          const item = targetList[i];
          const row = document.createElement('div');
          row.className = 'vtt-list-item active';
          const lbl = document.createElement('span');
          lbl.className = 'u-truncate';
          lbl.textContent = item.name;
          const rem = document.createElement('button');
          rem.type = 'button';
          rem.className = 'btn-danger-x';
          rem.textContent = '✕';
          rem.addEventListener('click', () => {
            targetList.splice(i, 1);
            renderPicked();
            renderSummaryBar();
          });
          row.append(lbl, rem);
          pickedBox.appendChild(row);
        }
      };
      renderPicked();

      const search = document.createElement('input');
      search.type = 'text';
      search.className = 'vtt-input';
      search.placeholder = `Search ${kind}s in Codex...`;
      card.appendChild(search);

      const catList = document.createElement('div');
      catList.className = 'wiz-scroll-list';
      card.appendChild(catList);

      const load = async () => {
        const calc = calculateCharacterStats(draft);
        const items = await fetchCatalog(kind, search.value.trim(), 80);
        catList.textContent = '';
        for (const it of items) {
          const st = it.structured as {
            minBab?: number;
            minAbilities?: Record<string, number>;
            prerequisites?: string;
            benefit?: string;
          };
          let prereqOk = true;
          if (!draft.gmOverrides?.ignorePrereqs) {
            if (typeof st.minBab === 'number' && calc.bab < st.minBab) {
              prereqOk = false;
            }
            if (st.minAbilities) {
              for (const [ak, req] of Object.entries(st.minAbilities)) {
                const cur = calc.abilities[ak as AbilityKey]?.total ?? 0;
                if (cur < req) prereqOk = false;
              }
            }
          }

          const row = document.createElement('div');
          row.className = 'vtt-list-item';
          const lbl = document.createElement('span');
          lbl.className = 'u-truncate';
          lbl.textContent = `${prereqOk ? '' : '⚠ '}${it.title}`;
          lbl.title = `${it.title} (${it.sourceBook || it.publisher})${st.prerequisites ? `\nPrereqs: ${st.prerequisites}` : ''}`;

          const addB = document.createElement('button');
          addB.type = 'button';
          addB.className = 'mini-btn';
          addB.textContent = '+ Add';
          addB.addEventListener('click', () => {
            targetList.push({
              id: `wiz-${kind}-${it.id}-${Date.now()}`,
              name: it.title,
              kind,
              ruleId: it.id,
              summary: st.benefit || it.summary,
            });
            renderPicked();
            renderSummaryBar();
          });
          row.append(lbl, addB);
          catList.appendChild(row);
        }
      };

      search.addEventListener('input', () => void load());
      void load();
      return card;
    };

    grid.append(
      buildCatalogColumn('Feats', 'feat', draft.feats),
      buildCatalogColumn('Traits', 'trait', draft.traits)
    );
    pane.appendChild(grid);
  }

  // --- Tab 7: Spells & Gear ---
  async function renderSpellsGearTab(): Promise<void> {
    const pane = win.tabPanes['Spells & Gear'];
    pane.textContent = '';

    const grid = document.createElement('div');
    grid.className = 'wiz-grid-2';

    // Spells column
    const spCard = document.createElement('div');
    spCard.className = 'lobby-subcard';
    const spTitle = document.createElement('div');
    spTitle.className = 'wiz-section-title';
    spTitle.textContent = `Spells (${draft.spells.length})`;
    spCard.appendChild(spTitle);

    const spPicked = document.createElement('div');
    spPicked.className = 'vtt-list';
    spPicked.style.maxHeight = '140px';
    spPicked.style.overflowY = 'auto';
    spCard.appendChild(spPicked);

    const renderSpPicked = () => {
      spTitle.textContent = `Spells (${draft.spells.length})`;
      spPicked.textContent = '';
      draft.spells.forEach((sp, i) => {
        const row = document.createElement('div');
        row.className = 'vtt-list-item active';
        const lbl = document.createElement('span');
        lbl.className = 'u-truncate';
        lbl.textContent = `${sp.name} (Lvl ${sp.level})`;
        const rem = document.createElement('button');
        rem.type = 'button';
        rem.className = 'btn-danger-x';
        rem.textContent = '✕';
        rem.addEventListener('click', () => {
          draft.spells.splice(i, 1);
          renderSpPicked();
        });
        row.append(lbl, rem);
        spPicked.appendChild(row);
      });
    };
    renderSpPicked();

    const spSearch = document.createElement('input');
    spSearch.type = 'text';
    spSearch.className = 'vtt-input';
    spSearch.placeholder = 'Search Codex spells...';
    spCard.appendChild(spSearch);

    const spList = document.createElement('div');
    spList.className = 'wiz-scroll-list';
    spCard.appendChild(spList);

    const loadSpells = async () => {
      const items = await fetchCatalog('spell', spSearch.value.trim(), 80);
      spList.textContent = '';
      for (const it of items) {
        const st = it.structured as { school?: string; levels?: Record<string, number> };
        const firstLvl = st.levels ? Math.min(...Object.values(st.levels)) : 1;
        const row = document.createElement('div');
        row.className = 'vtt-list-item';
        const lbl = document.createElement('span');
        lbl.className = 'u-truncate';
        lbl.textContent = `${it.title} (Lvl ${Number.isFinite(firstLvl) ? firstLvl : 1})`;
        const addB = document.createElement('button');
        addB.type = 'button';
        addB.className = 'mini-btn';
        addB.textContent = '+ Add';
        addB.addEventListener('click', () => {
          draft.spells.push({
            id: `wiz-spell-${it.id}-${Date.now()}`,
            name: it.title,
            level: Number.isFinite(firstLvl) ? firstLvl : 1,
            school: st.school || '',
            prepared: 1,
            cast: 0,
            ruleId: it.id,
            summary: it.summary,
          });
          renderSpPicked();
        });
        row.append(lbl, addB);
        spList.appendChild(row);
      }
    };
    spSearch.addEventListener('input', () => void loadSpells());
    void loadSpells();

    // Gear & Magic Items column
    const gCard = document.createElement('div');
    gCard.className = 'lobby-subcard';
    const gTitle = document.createElement('div');
    gTitle.className = 'wiz-section-title';
    gTitle.textContent = `Equipment & Magic Items (${draft.gear.length})`;
    gCard.appendChild(gTitle);

    const gPicked = document.createElement('div');
    gPicked.className = 'vtt-list';
    gPicked.style.maxHeight = '140px';
    gPicked.style.overflowY = 'auto';
    gCard.appendChild(gPicked);

    const renderGPicked = () => {
      gTitle.textContent = `Equipment & Magic Items (${draft.gear.length})`;
      gPicked.textContent = '';
      draft.gear.forEach((g, i) => {
        const row = document.createElement('div');
        row.className = 'vtt-list-item active';
        const lbl = document.createElement('span');
        lbl.className = 'u-truncate';
        lbl.textContent = `${g.name}${g.quantity && g.quantity > 1 ? ` ×${g.quantity}` : ''}`;
        const rem = document.createElement('button');
        rem.type = 'button';
        rem.className = 'btn-danger-x';
        rem.textContent = '✕';
        rem.addEventListener('click', () => {
          draft.gear.splice(i, 1);
          renderGPicked();
        });
        row.append(lbl, rem);
        gPicked.appendChild(row);
      });
    };
    renderGPicked();

    const gFilterRow = document.createElement('div');
    gFilterRow.className = 'panel-row';
    const gKindSel = document.createElement('select');
    gKindSel.className = 'vtt-select';
    gKindSel.style.width = '120px';
    for (const [v, l] of [
      ['equipment', 'Gear / Equip'],
      ['magic-item', 'Magic Items'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      gKindSel.appendChild(o);
    }
    const gSearch = document.createElement('input');
    gSearch.type = 'text';
    gSearch.className = 'vtt-input';
    gSearch.placeholder = 'Search gear or magic items...';
    gFilterRow.append(gKindSel, gSearch);
    gCard.appendChild(gFilterRow);

    const gList = document.createElement('div');
    gList.className = 'wiz-scroll-list';
    gCard.appendChild(gList);

    const loadGear = async () => {
      const items = await fetchCatalog(gKindSel.value, gSearch.value.trim(), 80);
      gList.textContent = '';
      for (const it of items) {
        const st = it.structured as { priceGp?: number; weightLbs?: number };
        const row = document.createElement('div');
        row.className = 'vtt-list-item';
        const lbl = document.createElement('span');
        lbl.className = 'u-truncate';
        lbl.textContent = `${it.title}${st.priceGp !== undefined ? ` (${st.priceGp} gp)` : ''}`;
        const addB = document.createElement('button');
        addB.type = 'button';
        addB.className = 'mini-btn';
        addB.textContent = '+ Add';
        addB.addEventListener('click', () => {
          draft.gear.push({
            id: `wiz-gear-${it.id}-${Date.now()}`,
            name: it.title,
            kind: 'gear',
            ruleId: it.id,
            quantity: 1,
            weight: st.weightLbs ?? 0,
            summary: it.summary,
          });
          renderGPicked();
        });
        row.append(lbl, addB);
        gList.appendChild(row);
      }
    };
    gKindSel.addEventListener('change', () => void loadGear());
    gSearch.addEventListener('input', () => void loadGear());
    void loadGear();

    grid.append(spCard, gCard);
    pane.appendChild(grid);
  }

  // --- Tab 8: GM Manual Overrides ---
  function renderGmOverridesTab(): void {
    if (!isGmOrAdmin) return;
    const pane = win.tabPanes['GM Overrides'];
    if (!pane) return;
    pane.textContent = '';

    const ov = (draft.gmOverrides = draft.gmOverrides ?? {});
    // Compute un-overridden baseline for display
    const baseCalc = calculateCharacterStats({ ...draft, gmOverrides: undefined });

    const card = document.createElement('div');
    card.className = 'lobby-subcard';

    const title = document.createElement('div');
    title.className = 'wiz-section-title';
    title.textContent = 'GM Manual Overrides (Non-Destructive)';
    card.appendChild(title);

    const bypassLbl = document.createElement('label');
    bypassLbl.className = 'token-control-player-row';
    const bypassChk = document.createElement('input');
    bypassChk.type = 'checkbox';
    bypassChk.checked = Boolean(ov.ignorePrereqs);
    bypassChk.addEventListener('change', () => {
      ov.ignorePrereqs = bypassChk.checked;
      void renderFeatsTraitsTab();
      renderSkillsTab();
    });
    bypassLbl.append(
      bypassChk,
      document.createTextNode('Ignore prerequisites & rank caps in this wizard')
    );
    card.appendChild(bypassLbl);

    const fieldsGrid = document.createElement('div');
    fieldsGrid.className = 'wiz-grid-2';

    const specs: Array<[keyof Pf1eGmOverrides, string, number]> = [
      ['hpMax', 'Max HP', draft.hp.max],
      ['ac', 'Total AC', baseCalc.ac.total],
      ['touchAc', 'Touch AC', baseCalc.ac.touch],
      ['flatFootedAc', 'Flat-Footed AC', baseCalc.ac.flatFooted],
      ['bab', 'BAB', baseCalc.bab],
      ['cmb', 'CMB', baseCalc.cmb],
      ['cmd', 'CMD', baseCalc.cmd],
      ['fort', 'Fortitude Save', baseCalc.saves.fort],
      ['ref', 'Reflex Save', baseCalc.saves.ref],
      ['will', 'Will Save', baseCalc.saves.will],
      ['initiative', 'Initiative', baseCalc.initiative],
      ['speedFt', 'Speed (ft)', draft.speedFt],
    ];

    for (const [key, label, calcVal] of specs) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';
      const l = document.createElement('span');
      l.textContent = `${label} (calc: ${calcVal})`;
      const right = document.createElement('div');
      right.className = 'panel-row';

      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'vtt-input';
      inp.style.width = '76px';
      inp.placeholder = String(calcVal);
      const curVal = ov[key];
      inp.value = typeof curVal === 'number' ? String(curVal) : '';
      inp.addEventListener('change', () => {
        const raw = inp.value.trim();
        (ov as Record<string, unknown>)[key] = raw === '' ? null : Number(raw);
        if (key === 'hpMax' && typeof ov.hpMax === 'number') {
          draft.hp.max = ov.hpMax;
          draft.hp.current = Math.min(draft.hp.current, ov.hpMax);
        }
        if (key === 'speedFt' && typeof ov.speedFt === 'number') {
          draft.speedFt = ov.speedFt;
        }
        renderSummaryBar();
      });

      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'btn-danger-x';
      clr.textContent = '✕';
      clr.title = 'Clear override';
      clr.addEventListener('click', () => {
        (ov as Record<string, unknown>)[key] = null;
        inp.value = '';
        renderSummaryBar();
      });

      right.append(inp, clr);
      row.append(l, right);
      fieldsGrid.appendChild(row);
    }

    card.appendChild(fieldsGrid);

    const noteIn = document.createElement('input');
    noteIn.type = 'text';
    noteIn.className = 'vtt-input';
    noteIn.placeholder = 'GM override note / reason...';
    noteIn.value = ov.note ?? '';
    noteIn.addEventListener('input', () => {
      ov.note = noteIn.value;
    });
    card.appendChild(noteIn);

    pane.appendChild(card);
  }

  async function refreshAllCatalogTabs(): Promise<void> {
    await Promise.all([
      renderRaceTab(),
      renderClassesTab(),
      renderFeatsTraitsTab(),
      renderSpellsGearTab(),
    ]);
  }

  // Navigation buttons
  function stepTab(delta: number): void {
    const idx = tabs.indexOf(win.state.activeTab || tabs[0]);
    const nextIdx = Math.max(0, Math.min(tabs.length - 1, idx + delta));
    win.state.activeTab = tabs[nextIdx];
    const tabBtns = win.win.querySelectorAll<HTMLButtonElement>('.floating-win-tab');
    tabBtns.forEach((b) => {
      if (b.textContent === win.state.activeTab) b.click();
    });
  }
  backBtn.addEventListener('click', () => stepTab(-1));
  nextBtn.addEventListener('click', () => stepTab(1));

  // Save / Save As
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    statusMsg.textContent = 'Saving...';
    try {
      let saved: Pf1eCharacter;
      if (opts.mode === 'create' || !draft.id) {
        const res = await api.createCharacter({
          ...draft,
          ...(targetCampaignId ? { campaignId: targetCampaignId } : {}),
        } as Partial<Pf1eCharacter>);
        saved = res.character;
      } else {
        const res = await api.updateCharacter(draft.id, draft);
        saved = res.character;
      }
      opts.onSaved?.(saved);
      win.win.remove();
    } catch (err) {
      statusMsg.textContent = `Save failed: ${err instanceof Error ? err.message : 'error'}`;
      saveBtn.disabled = false;
    }
  });

  saveAsBtn.addEventListener('click', async () => {
    if (!draft.id) return;
    const nextName = window.prompt('Save independent copy as:', `${draft.name} (Copy)`);
    if (!nextName || !nextName.trim()) return;
    saveAsBtn.disabled = true;
    try {
      const copyPayload: Partial<Pf1eCharacter> & { campaignId?: number | null } = {
        ...structuredClone(draft),
        name: nextName.trim(),
        campaignId: targetCampaignId,
      };
      delete copyPayload.id;
      delete copyPayload.createdAt;
      delete copyPayload.updatedAt;
      const { character: cloned } = await api.createCharacter(copyPayload);
      opts.onSaved?.(cloned);
      win.win.remove();
    } catch (err) {
      statusMsg.textContent = `Save As failed: ${err instanceof Error ? err.message : 'error'}`;
      saveAsBtn.disabled = false;
    }
  });

  // Initial render
  renderSummaryBar();
  renderConfigureTab();
  renderAbilitiesTab();
  renderSkillsTab();
  renderGmOverridesTab();
  void refreshAllCatalogTabs();

  void api.getPf1eCatalogSources().then((s) => {
    sourcesData = s;
    renderConfigureTab();
  });
}
