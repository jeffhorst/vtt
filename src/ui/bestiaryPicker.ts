import { api } from '../api';
import { runtime } from '../state';
import type {
  FloatingWindowInstance,
  Pf1eCharacter,
  Pf1eCodexNode,
  Pf1eRuleDetail,
  Pf1eRuleSummary,
} from '../types';
import { createBlankCharacterPayload } from './characterSheet';
import { populateSanitizedHtml } from './codexWindow';
import { createFloatingWindow } from './floatingWindow';

export type BestiaryTargetCategory = 'npc' | 'mob';

export interface BestiaryPickerCallbacks {
  category: BestiaryTargetCategory;
  onCreated: (char: Pf1eCharacter, placeOnMap: boolean) => Promise<void>;
  onOpenSheet: (char: Pf1eCharacter) => void;
}

let pickerWin: FloatingWindowInstance | null = null;
let pickerCallbacks: BestiaryPickerCallbacks | null = null;
let targetCategory: BestiaryTargetCategory = 'mob';
let syncCategoryUi: (() => void) | null = null;

export function openBestiaryPicker(callbacks: BestiaryPickerCallbacks): void {
  const prevCategory = targetCategory;
  targetCategory = callbacks.category;
  pickerCallbacks = callbacks;

  if (pickerWin) {
    if (prevCategory !== targetCategory) {
      syncCategoryUi?.();
    }
    pickerWin.setOpen(true);
    return;
  }

  const catLabel = () => (targetCategory === 'npc' ? 'NPC' : 'Mob');

  const win = createFloatingWindow({
    title: `Add ${catLabel()} from Bestiary`,
    x: Math.max(24, Math.round(window.innerWidth / 2 - 340)),
    y: 65,
    w: 680,
    h: 500,
    resizable: true,
    rotatable: true,
    collapsible: true,
    closable: true,
    defaultCollapsed: false,
    storageKey: 'bestiary-picker',
  });
  pickerWin = win;
  win.body.classList.add('codex-body');

  // 1. Codex-style toolbar: [Back, Fwd, Home] | [Aa slider] | [+ Blank Mob, Search]
  const controlsRow = document.createElement('div');
  controlsRow.className = 'codex-toolbar';

  const navGroup = document.createElement('div');
  navGroup.className = 'panel-row codex-nav-group';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'mini-btn';
  backBtn.textContent = '◀';
  backBtn.title = 'Back';
  backBtn.disabled = true;

  const fwdBtn = document.createElement('button');
  fwdBtn.type = 'button';
  fwdBtn.className = 'mini-btn';
  fwdBtn.textContent = '▶';
  fwdBtn.title = 'Forward';
  fwdBtn.disabled = true;

  const homeBtn = document.createElement('button');
  homeBtn.type = 'button';
  homeBtn.className = 'mini-btn';
  homeBtn.textContent = 'Home';
  homeBtn.title = 'Bestiary Home';

  navGroup.append(backBtn, fwdBtn, homeBtn);

  const fontGroup = document.createElement('div');
  fontGroup.className = 'panel-row codex-font-group';

  const fontLabel = document.createElement('span');
  fontLabel.className = 'panel-label';
  fontLabel.textContent = 'Aa';
  fontLabel.style.fontSize = '13px';

  let savedFontSize = 13;
  const fontSlider = document.createElement('input');
  fontSlider.type = 'range';
  fontSlider.min = '10';
  fontSlider.max = '24';
  fontSlider.step = '1';
  fontSlider.value = String(savedFontSize);
  fontSlider.className = 'paint-slider';
  fontSlider.style.width = '76px';

  const fontVal = document.createElement('span');
  fontVal.className = 'vtt-status-text';
  fontVal.style.minWidth = '28px';
  fontVal.style.textAlign = 'right';
  fontVal.textContent = `${savedFontSize}px`;
  fontGroup.append(fontLabel, fontSlider, fontVal);

  const searchGroup = document.createElement('div');
  searchGroup.className = 'panel-row codex-search-group';

  const blankBtn = document.createElement('button');
  blankBtn.type = 'button';
  blankBtn.className = 'mini-btn';
  blankBtn.textContent = '+ Blank';
  blankBtn.title = `Create an empty custom ${catLabel()} character sheet`;
  blankBtn.addEventListener('click', async () => {
    blankBtn.disabled = true;
    try {
      const payload = createBlankCharacterPayload(
        targetCategory,
        `New ${targetCategory.toUpperCase()}`
      );
      const { character } = await api.createCharacter(
        payload,
        targetCategory === 'mob' ? runtime.activeSceneId : undefined
      );
      await pickerCallbacks?.onCreated(character, false);
      pickerCallbacks?.onOpenSheet(character);
      win.setOpen(false);
    } finally {
      blankBtn.disabled = false;
    }
  });

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'vtt-input';
  searchInput.style.width = '130px';

  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = 'mini-btn';
  searchBtn.textContent = 'Search';

  searchGroup.append(blankBtn, searchInput, searchBtn);
  controlsRow.append(navGroup, fontGroup, searchGroup);

  // 2. Codex Split View (Tree/Results | Splitter | Full Entry Reader)
  const split = document.createElement('div');
  split.className = 'codex-split';

  const listPane = document.createElement('div');
  listPane.className = 'codex-list';

  const splitter = document.createElement('div');
  splitter.className = 'codex-splitter';
  splitter.setAttribute('role', 'separator');
  splitter.setAttribute('aria-orientation', 'vertical');

  const readerPane = document.createElement('div');
  readerPane.className = 'codex-reader';
  readerPane.style.fontSize = `${savedFontSize}px`;

  split.append(listPane, splitter, readerPane);
  win.body.append(controlsRow, split);

  fontSlider.addEventListener('input', () => {
    savedFontSize = Number(fontSlider.value) || 13;
    readerPane.style.fontSize = `${savedFontSize}px`;
    fontVal.textContent = `${savedFontSize}px`;
  });

  // Resizable splitter
  let draggingSplit = false;
  let dragStartX = 0;
  let dragStartWidth = 220;
  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    draggingSplit = true;
    dragStartX = e.clientX;
    dragStartWidth = listPane.offsetWidth || 220;
    splitter.classList.add('dragging');
    splitter.setPointerCapture(e.pointerId);
  });
  splitter.addEventListener('pointermove', (e) => {
    if (!draggingSplit) return;
    const minW = 120;
    const maxW = Math.max(minW, split.clientWidth - 160);
    const nextW = Math.min(maxW, Math.max(minW, dragStartWidth + (e.clientX - dragStartX)));
    split.style.setProperty('--codex-list-width', `${Math.round(nextW)}px`);
  });
  const stopSplitDrag = (e: PointerEvent) => {
    if (!draggingSplit) return;
    draggingSplit = false;
    splitter.classList.remove('dragging');
    if (splitter.hasPointerCapture(e.pointerId)) {
      splitter.releasePointerCapture(e.pointerId);
    }
  };
  splitter.addEventListener('pointerup', stopSplitDrag);
  splitter.addEventListener('pointercancel', stopSplitDrag);

  // 3. Navigation State & 10-entry History
  let activeRuleId: number | null = null;
  let currentRule: Pf1eRuleDetail | null = null;
  let activeNodePath: string | null = null;
  let isHomeActive = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const nodeCache = new Map<string, Pf1eCodexNode[]>();
  const expandedPaths = new Set<string>();

  type NavTarget = number | string; // ruleId/slug or '__home__'
  const navHistory: NavTarget[] = [];
  let navIndex = -1;

  function syncNavButtons(): void {
    backBtn.disabled = navIndex <= 0;
    fwdBtn.disabled = navIndex < 0 || navIndex >= navHistory.length - 1;
  }

  function pushNavHistory(target: NavTarget): void {
    if (navIndex >= 0 && navHistory[navIndex] === target) {
      syncNavButtons();
      return;
    }
    navHistory.splice(navIndex + 1);
    navHistory.push(target);
    if (navHistory.length > 10) navHistory.shift();
    navIndex = navHistory.length - 1;
    syncNavButtons();
  }

  backBtn.addEventListener('click', () => {
    if (navIndex <= 0) return;
    navIndex--;
    syncNavButtons();
    const target = navHistory[navIndex];
    if (target === '__home__') void openBestiaryHome(false);
    else void openEntry(target, false);
  });

  fwdBtn.addEventListener('click', () => {
    if (navIndex < 0 || navIndex >= navHistory.length - 1) return;
    navIndex++;
    syncNavButtons();
    const target = navHistory[navIndex];
    if (target === '__home__') void openBestiaryHome(false);
    else void openEntry(target, false);
  });

  homeBtn.addEventListener('click', () => {
    void openBestiaryHome(true);
  });

  function renderEntryDetail(
    rule: Pf1eRuleDetail,
    pushHistory = true,
    isHome = false
  ): void {
    isHomeActive = isHome;
    activeRuleId = isHome ? null : rule.id;
    currentRule = rule;
    if (pushHistory) pushNavHistory(rule.id);
    readerPane.textContent = '';

    const header = document.createElement('div');
    header.className = 'codex-reader-header';
    header.style.flexDirection = 'row';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'flex-start';
    header.style.gap = '8px';

    const titleWrap = document.createElement('div');
    titleWrap.style.display = 'flex';
    titleWrap.style.alignItems = 'center';
    titleWrap.style.gap = '6px';
    titleWrap.style.flexWrap = 'wrap';

    const titleEl = document.createElement('h3');
    titleEl.className = 'codex-reader-title';
    titleEl.textContent = rule.title;
    titleWrap.appendChild(titleEl);

    if (!isHome) {
      const actions = document.createElement('div');
      actions.className = 'panel-row';
      actions.style.gap = '6px';
      actions.style.flexShrink = '0';

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'mini-btn';
      addBtn.textContent = `+ Add ${catLabel()}`;

      const addPlaceBtn = document.createElement('button');
      addPlaceBtn.type = 'button';
      addPlaceBtn.className = 'mini-btn';
      addPlaceBtn.textContent = '+ Place';
      addPlaceBtn.title = `Add to ${catLabel()}s and place on map`;

      const runImport = async (btn: HTMLButtonElement, placeOnMap: boolean) => {
        addBtn.disabled = true;
        addPlaceBtn.disabled = true;
        const prev = btn.textContent;
        btn.textContent = '...';
        try {
          const { character } = await api.importBestiaryCharacter(
            rule.id,
            targetCategory,
            targetCategory === 'mob' ? runtime.activeSceneId : undefined
          );
          await pickerCallbacks?.onCreated(character, placeOnMap);
          btn.textContent = 'Added ✓';
          setTimeout(() => {
            btn.textContent = prev;
            addBtn.disabled = false;
            addPlaceBtn.disabled = false;
          }, 900);
        } catch (err) {
          console.warn('Bestiary import failed:', err);
          btn.textContent = 'Failed';
          btn.title = err instanceof Error ? err.message : 'Import failed';
          setTimeout(() => {
            btn.textContent = prev;
            addBtn.disabled = false;
            addPlaceBtn.disabled = false;
          }, 1500);
        }
      };

      addBtn.addEventListener('click', () => void runImport(addBtn, false));
      addPlaceBtn.addEventListener('click', () => void runImport(addPlaceBtn, true));

      actions.append(addBtn, addPlaceBtn);
      header.append(titleWrap, actions);
    } else {
      header.append(titleWrap);
    }
    readerPane.appendChild(header);

    const content = document.createElement('div');
    content.className = 'codex-html';
    populateSanitizedHtml(
      content,
      rule.contentHtml || `<p>${rule.summary}</p>`
    );

    content.addEventListener('click', (e) => {
      const anchor = (e.target as HTMLElement | null)?.closest('a');
      if (!anchor) return;
      const href = (anchor.getAttribute('href') || '').trim();
      const linkText = (anchor.textContent || '').trim().toLowerCase();
      if (href.startsWith('/') || linkText === 'home') {
        e.preventDefault();
        const slug = href.split('#')[0].replace(/^\/+|\/+$/g, '');
        if (!slug || slug.toLowerCase() === 'home' || slug.toLowerCase() === 'bestiary') {
          void openBestiaryHome(true);
        } else {
          void openEntry(slug, true);
        }
      } else if (href.startsWith('#')) {
        e.preventDefault();
        const targetId = decodeURIComponent(href.slice(1));
        if (targetId) {
          const targetEl =
            content.querySelector<HTMLElement>(`[id="${CSS.escape(targetId)}"]`) ??
            content.querySelector<HTMLElement>(`[name="${CSS.escape(targetId)}"]`);
          if (targetEl) {
            let cur: HTMLElement | null = targetEl;
            while (cur && cur !== content) {
              if (cur.classList.contains('codex-sec')) {
                cur.classList.remove('collapsed');
                const ch = cur.querySelector<HTMLElement>(':scope > .codex-sec-heading > .codex-sec-chevron');
                if (ch) ch.textContent = '▾';
              }
              cur = cur.parentElement;
            }
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }
      }
    });

    readerPane.appendChild(content);
    readerPane.scrollTop = 0;
  }

  async function openEntry(idOrSlug: number | string, pushHistory = true): Promise<void> {
    readerPane.textContent = 'Loading...';
    try {
      const { rule } = await api.getPf1eRule(idOrSlug);
      renderEntryDetail(rule, pushHistory);
    } catch {
      readerPane.textContent = 'Bestiary entry not found.';
    }
  }

  async function openBestiaryHome(pushHistory = true): Promise<void> {
    isHomeActive = true;
    activeRuleId = null;
    activeNodePath = '__home__';
    if (pushHistory) pushNavHistory('__home__');
    readerPane.textContent = 'Loading...';
    try {
      const { rule } = await api.getPf1eRule('bestiary');
      renderEntryDetail(rule, false, true);
    } catch {
      readerPane.textContent = 'Select a Bestiary creature from the left.';
    }
  }

  async function loadTreeChildren(parentPath: string): Promise<Pf1eCodexNode[]> {
    const cached = nodeCache.get(parentPath);
    if (cached) return cached;
    const { nodes } = await api.getPf1eTree(parentPath);
    nodeCache.set(parentPath, nodes);
    return nodes;
  }

  function renderTreeNodes(
    nodes: Pf1eCodexNode[],
    container: HTMLElement,
    depth: number
  ): void {
    for (const node of nodes) {
      const isExpanded = node.isFolder && expandedPaths.has(node.nodePath);
      const row = document.createElement('div');
      row.className = 'codex-tree-row';
      if (node.isFolder) row.classList.add('folder');
      if (isExpanded) row.classList.add('expanded');
      if (
        node.nodePath === activeNodePath ||
        (!node.isFolder && node.ruleId !== null && node.ruleId === activeRuleId)
      ) {
        row.classList.add('active');
      }
      row.style.paddingLeft = `${10 + depth * 14}px`;
      row.dataset.nodePath = node.nodePath;

      if (node.isFolder) {
        const chevron = document.createElement('span');
        chevron.className = 'codex-tree-chevron';
        chevron.textContent = isExpanded ? '▾' : '▸';
        row.appendChild(chevron);
      }

      const label = document.createElement('span');
      label.className = 'codex-tree-label';
      label.textContent = node.label;
      row.appendChild(label);

      row.addEventListener('click', async () => {
        activeNodePath = node.nodePath;
        if (node.isFolder) {
          if (expandedPaths.has(node.nodePath)) {
            expandedPaths.delete(node.nodePath);
          } else {
            expandedPaths.add(node.nodePath);
            if (!nodeCache.has(node.nodePath)) {
              await loadTreeChildren(node.nodePath).catch(() => {});
            }
          }
          if (node.ruleId !== null) {
            void openEntry(node.ruleId);
          }
          await renderAccordionTree();
          return;
        }

        if (node.ruleId !== null) {
          listPane
            .querySelectorAll('.codex-tree-row.active')
            .forEach((el) => el.classList.remove('active'));
          row.classList.add('active');
          void openEntry(node.ruleId);
        }
      });

      const targetHost =
        depth === 0 && node.isFolder
          ? (() => {
              const g = document.createElement('div');
              g.className = 'codex-tree-group';
              container.appendChild(g);
              row.classList.add('top-level');
              return g;
            })()
          : container;

      targetHost.appendChild(row);

      if (isExpanded) {
        const children = nodeCache.get(node.nodePath);
        const childrenWrap = document.createElement('div');
        childrenWrap.className = 'codex-tree-children';
        if (children) {
          renderTreeNodes(children, childrenWrap, depth + 1);
        } else {
          const loadingEl = document.createElement('div');
          loadingEl.className = 'vtt-status-text';
          loadingEl.style.paddingLeft = `${24 + depth * 14}px`;
          loadingEl.textContent = 'Loading...';
          childrenWrap.appendChild(loadingEl);
        }
        targetHost.appendChild(childrenWrap);
      }
    }
  }

  async function renderAccordionTree(): Promise<void> {
    const roots = await loadTreeChildren('bestiary');
    listPane.textContent = '';

    const homeRow = document.createElement('div');
    homeRow.className = 'codex-tree-row';
    if (isHomeActive || activeNodePath === '__home__') {
      homeRow.classList.add('active');
    }
    homeRow.style.paddingLeft = '10px';
    const homeLbl = document.createElement('span');
    homeLbl.className = 'codex-tree-label';
    homeLbl.textContent = 'Bestiary Home';
    homeRow.appendChild(homeLbl);
    homeRow.addEventListener('click', () => {
      listPane
        .querySelectorAll('.codex-tree-row.active')
        .forEach((el) => el.classList.remove('active'));
      homeRow.classList.add('active');
      void openBestiaryHome(true);
    });
    listPane.appendChild(homeRow);

    renderTreeNodes(roots, listPane, 0);
  }

  function renderResults(rules: Pf1eRuleSummary[], total: number): void {
    listPane.textContent = '';

    const headerBar = document.createElement('div');
    headerBar.className = 'codex-search-header';

    const countEl = document.createElement('div');
    countEl.className = 'vtt-status-text';
    countEl.textContent =
      rules.length === 0 ? 'No matching creatures.' : `Showing ${rules.length} of ${total}`;

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'mini-btn';
    clearBtn.textContent = 'Browse Tree';
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      void refresh();
    });

    headerBar.append(countEl, clearBtn);
    listPane.appendChild(headerBar);

    for (const r of rules) {
      const item = document.createElement('div');
      item.className = 'vtt-list-item';
      item.style.cursor = 'pointer';
      if (r.id === activeRuleId) item.classList.add('active');

      const title = document.createElement('span');
      title.className = 'u-truncate';
      title.textContent = r.title;
      item.appendChild(title);

      item.addEventListener('click', () => {
        listPane
          .querySelectorAll('.vtt-list-item.active')
          .forEach((el) => el.classList.remove('active'));
        item.classList.add('active');
        void openEntry(r.id);
      });
      listPane.appendChild(item);
    }
  }

  async function refresh(): Promise<void> {
    const q = searchInput.value.trim();
    if (!q) {
      await renderAccordionTree();
      if (activeRuleId === null && !isHomeActive) {
        await openBestiaryHome(true);
      }
      return;
    }
    try {
      const { rules, total } = await api.searchPf1eRules({
        q,
        category: 'bestiary',
        limit: 60,
      });
      renderResults(rules, total);
    } catch {
      listPane.textContent = 'Could not search Bestiary.';
    }
  }

  const triggerSearchNow = () => {
    clearTimeout(searchTimer);
    void refresh();
  };

  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void refresh(), 200);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') triggerSearchNow();
  });
  searchBtn.addEventListener('click', triggerSearchNow);

  syncCategoryUi = () => {
    const winTitleEl = win.win.querySelector('.floating-win-title');
    if (winTitleEl) {
      winTitleEl.textContent = `⠿ Add ${catLabel()} from Bestiary`;
    }
    blankBtn.title = `Create an empty custom ${catLabel()} character sheet`;
    if (currentRule) {
      renderEntryDetail(currentRule, false, isHomeActive);
    }
  };

  void refresh();
}
