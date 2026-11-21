import { api } from '../api';
import { runtime } from '../state';
import type {
  FloatingWindowInstance,
  Pf1eCodexNode,
  Pf1eRaceStructured,
  Pf1eRuleDetail,
  Pf1eRuleSummary,
} from '../types';
import { createFloatingWindow } from './floatingWindow';

export interface CodexController {
  win: FloatingWindowInstance;
  refresh: () => Promise<void>;
  openRule: (idOrSlug: number | string) => Promise<void>;
}

function populateSanitizedHtml(target: HTMLElement, rawHtml: string): void {
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  doc
    .querySelectorAll('script, style, iframe, object, embed, form')
    .forEach((el) => el.remove());
  target.replaceChildren(...Array.from(doc.body.childNodes));
}

function formatAbilityMods(mods: Record<string, number>, anyPlus?: number): string {
  const parts = Object.entries(mods).map(
    ([k, v]) => `${v >= 0 ? `+${v}` : v} ${k.toUpperCase()}`
  );
  if (anyPlus !== undefined) {
    parts.push(`${anyPlus >= 0 ? `+${anyPlus}` : anyPlus} Any`);
  }
  return parts.length > 0 ? parts.join(', ') : 'None';
}

export function createCodexWindow(callbacks: {
  onPostToChat: () => Promise<void>;
  onApplyRule?: (rule: Pf1eRuleDetail) => void;
  onClose?: () => void;
}): CodexController {
  const win = createFloatingWindow({
    title: 'Codex',
    x: 450,
    y: 80,
    w: 580,
    h: 460,
    closable: true,
    rotatable: true,
    collapsible: true,
    defaultCollapsed: true,
    storageKey: 'codex',
    onClose: () => callbacks.onClose?.(),
  });

  win.body.classList.add('codex-body');

  const controlsRow = document.createElement('div');
  controlsRow.className = 'panel-row';
  controlsRow.style.gap = '6px';
  controlsRow.style.justifyContent = 'flex-start';
  controlsRow.style.flexShrink = '0';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'mini-btn';
  backBtn.textContent = '◀';
  backBtn.title = 'Back';
  backBtn.disabled = true;
  backBtn.style.flexShrink = '0';

  const fwdBtn = document.createElement('button');
  fwdBtn.type = 'button';
  fwdBtn.className = 'mini-btn';
  fwdBtn.textContent = '▶';
  fwdBtn.title = 'Forward';
  fwdBtn.disabled = true;
  fwdBtn.style.flexShrink = '0';

  const homeBtn = document.createElement('button');
  homeBtn.type = 'button';
  homeBtn.className = 'mini-btn';
  homeBtn.textContent = 'Home';
  homeBtn.title = 'Codex Home';
  homeBtn.style.flexShrink = '0';

  const categorySelect = document.createElement('select');
  categorySelect.className = 'vtt-select';
  categorySelect.style.width = '150px';
  categorySelect.style.flexShrink = '0';
  categorySelect.innerHTML = '<option value="">All Categories</option>';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'vtt-input';
  searchInput.placeholder = 'Search PF1e rules, races, spells, feats...';
  searchInput.style.width = '150px';
  searchInput.style.flexShrink = '0';

  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = 'mini-btn';
  searchBtn.textContent = 'Search';
  searchBtn.style.flexShrink = '0';

  controlsRow.append(backBtn, fwdBtn, homeBtn, categorySelect, searchInput, searchBtn);

  const split = document.createElement('div');
  split.className = 'codex-split';

  const listPane = document.createElement('div');
  listPane.className = 'codex-list';

  const splitter = document.createElement('div');
  splitter.className = 'codex-splitter';
  splitter.setAttribute('role', 'separator');
  splitter.setAttribute('aria-orientation', 'vertical');
  splitter.setAttribute('aria-label', 'Resize rule list and entry');

  const readerPane = document.createElement('div');
  readerPane.className = 'codex-reader';
  readerPane.textContent = 'Select a rule entry to read.';

  split.append(listPane, splitter, readerPane);
  win.body.append(controlsRow, split);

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
    const minWidth = 120;
    const maxWidth = Math.max(minWidth, split.clientWidth - 160);
    const nextWidth = Math.min(
      maxWidth,
      Math.max(minWidth, dragStartWidth + (e.clientX - dragStartX))
    );
    split.style.setProperty('--codex-list-width', `${Math.round(nextWidth)}px`);
  });

  function stopSplitDrag(e: PointerEvent): void {
    if (!draggingSplit) return;
    draggingSplit = false;
    splitter.classList.remove('dragging');
    if (splitter.hasPointerCapture(e.pointerId)) {
      splitter.releasePointerCapture(e.pointerId);
    }
  }

  splitter.addEventListener('pointerup', stopSplitDrag);
  splitter.addEventListener('pointercancel', stopSplitDrag);

  let activeRuleId: number | null = null;
  let activeNodePath: string | null = null;
  let isHomeActive = false;
  let categoriesLoaded = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const nodeCache = new Map<string, Pf1eCodexNode[]>();
  const expandedPaths = new Set<string>();

  type CodexNavTarget = number | '__home__';
  const MAX_CODEX_HISTORY = 10;
  const CODEX_HISTORY_KEY = 'vtt-codex-history';
  let navHistory: CodexNavTarget[] = [];
  let navIndex = -1;

  try {
    const raw = localStorage.getItem(CODEX_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        history?: unknown;
        index?: unknown;
      };
      if (Array.isArray(parsed.history)) {
        navHistory = parsed.history
          .filter(
            (id): id is CodexNavTarget =>
              typeof id === 'number' || id === '__home__'
          )
          .slice(-MAX_CODEX_HISTORY);
        if (
          typeof parsed.index === 'number' &&
          parsed.index >= -1 &&
          parsed.index < navHistory.length
        ) {
          navIndex = parsed.index;
        } else {
          navIndex = navHistory.length - 1;
        }
      }
    }
  } catch {
    // ignore storage errors
  }

  function syncNavButtons(): void {
    backBtn.disabled = navIndex <= 0;
    fwdBtn.disabled = navIndex < 0 || navIndex >= navHistory.length - 1;
  }

  function saveNavHistory(): void {
    try {
      localStorage.setItem(
        CODEX_HISTORY_KEY,
        JSON.stringify({ history: navHistory, index: navIndex })
      );
    } catch {
      // ignore storage errors
    }
  }

  function pushNavHistory(target: CodexNavTarget): void {
    if (navIndex >= 0 && navHistory[navIndex] === target) {
      syncNavButtons();
      return;
    }
    navHistory = navHistory.slice(0, navIndex + 1);
    navHistory.push(target);
    if (navHistory.length > MAX_CODEX_HISTORY) {
      navHistory = navHistory.slice(navHistory.length - MAX_CODEX_HISTORY);
    }
    navIndex = navHistory.length - 1;
    saveNavHistory();
    syncNavButtons();
  }

  backBtn.addEventListener('click', () => {
    if (navIndex <= 0) return;
    navIndex -= 1;
    saveNavHistory();
    syncNavButtons();
    const target = navHistory[navIndex];
    if (target === '__home__') void openHomePage(false);
    else void openRuleByIdOrSlug(target, false);
  });

  fwdBtn.addEventListener('click', () => {
    if (navIndex < 0 || navIndex >= navHistory.length - 1) return;
    navIndex += 1;
    saveNavHistory();
    syncNavButtons();
    const target = navHistory[navIndex];
    if (target === '__home__') void openHomePage(false);
    else void openRuleByIdOrSlug(target, false);
  });

  homeBtn.addEventListener('click', () => {
    void openHomePage(true);
  });

  syncNavButtons();

  const CATEGORY_TO_TREE_KEY: Record<string, string> = {
    'basics-ability-scores': 'basics',
    races: 'races',
    traits: 'traits',
    classes: 'classes',
    feats: 'feats',
    skills: 'skills',
    equipment: 'equipment',
    'magic-items': 'magic-items',
    magic: 'magic',
    bestiary: 'bestiary',
    gamemastering: 'gamemastering',
    'alternative-rule-systems': 'alternative-rule-systems',
    'alignment-description': 'basics/alignment-description',
  };

  async function loadCategories(): Promise<void> {
    if (!runtime.currentUser) return;
    try {
      const { categories } = await api.listPf1eCategories();
      const prev = categorySelect.value;
      categorySelect.innerHTML = '<option value="">All Categories</option>';
      for (const c of categories) {
        const opt = document.createElement('option');
        opt.value = c.category;
        opt.textContent = `${c.category} (${c.count})`;
        categorySelect.appendChild(opt);
      }
      categorySelect.value = prev;
      categoriesLoaded = true;
    } catch {
      // ignore if not signed in yet
    }
  }

  function renderRuleDetail(rule: Pf1eRuleDetail, pushHistory = true): void {
    isHomeActive = false;
    activeRuleId = rule.id;
    if (pushHistory) {
      pushNavHistory(rule.id);
    }
    readerPane.textContent = '';

    const header = document.createElement('div');
    header.className = 'codex-reader-header';

    const titleWrap = document.createElement('div');
    titleWrap.style.display = 'flex';
    titleWrap.style.alignItems = 'center';
    titleWrap.style.gap = '6px';
    titleWrap.style.flexWrap = 'wrap';

    const titleEl = document.createElement('h3');
    titleEl.className = 'codex-reader-title';
    titleEl.textContent = rule.title;

    const catBadge = document.createElement('span');
    catBadge.className = 'vtt-badge';
    catBadge.textContent = rule.category;

    titleWrap.append(titleEl, catBadge);
    header.appendChild(titleWrap);
    readerPane.appendChild(header);

    const structured = rule.structured as Partial<Pf1eRaceStructured>;
    if (structured?.kind === 'race') {
      const card = document.createElement('div');
      card.className = 'lobby-subcard';
      card.style.marginBottom = '8px';
      card.style.padding = '8px';
      const lines: string[] = [
        `Ability Mods: ${formatAbilityMods(structured.abilityMods ?? {}, structured.anyAbilityBonus)}`,
      ];
      if (structured.size) lines.push(`Size: ${structured.size}`);
      if (structured.baseSpeedFt !== undefined) {
        lines.push(
          `Speed: ${structured.baseSpeedFt} ft.${structured.slowAndSteady ? ' (Slow and Steady)' : ''}`
        );
      }
      if (structured.senses && structured.senses.length > 0) {
        lines.push(`Senses: ${structured.senses.join(', ')}`);
      }
      if (structured.languages) {
        lines.push(`Languages: ${structured.languages}`);
      }
      for (const line of lines) {
        const p = document.createElement('div');
        p.style.fontSize = '12px';
        p.style.color = 'var(--text-main)';
        p.textContent = line;
        card.appendChild(p);
      }
      readerPane.appendChild(card);
    }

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
        if (
          !slug ||
          slug.toLowerCase() === 'home' ||
          slug.toLowerCase() === 'index.html' ||
          linkText === 'home'
        ) {
          void openHomePage(true);
        } else {
          void openRuleByIdOrSlug(slug);
        }
      } else if (href.startsWith('#')) {
        e.preventDefault();
        const targetId = decodeURIComponent(href.slice(1));
        if (targetId) {
          const targetEl =
            content.querySelector<HTMLElement>(`[id="${CSS.escape(targetId)}"]`) ??
            content.querySelector<HTMLElement>(`[name="${CSS.escape(targetId)}"]`);
          targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });

    readerPane.appendChild(content);
    readerPane.scrollTop = 0;
  }

  async function openHomePage(pushHistory = true): Promise<void> {
    isHomeActive = true;
    activeRuleId = null;
    activeNodePath = '__home__';
    if (pushHistory) {
      pushNavHistory('__home__');
    }

    readerPane.textContent = '';

    const header = document.createElement('div');
    header.className = 'codex-reader-header';
    const titleEl = document.createElement('h3');
    titleEl.className = 'codex-reader-title';
    titleEl.textContent = 'Pathfinder 1e Codex — Home';
    header.appendChild(titleEl);
    readerPane.appendChild(header);

    if (!runtime.currentUser) {
      const msg = document.createElement('p');
      msg.className = 'vtt-status-text';
      msg.textContent = 'Sign in to browse the PF1e Codex.';
      readerPane.appendChild(msg);
      return;
    }

    try {
      const roots = await loadTreeChildren('');
      const sublayers = await Promise.all(
        roots.map((r) => loadTreeChildren(r.nodePath).catch(() => [] as Pf1eCodexNode[]))
      );

      const grid = document.createElement('div');
      grid.style.display = 'grid';
      grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(220px, 1fr))';
      grid.style.gap = '10px';
      grid.style.marginTop = '6px';

      roots.forEach((root, idx) => {
        const card = document.createElement('div');
        card.className = 'lobby-subcard';
        card.style.padding = '8px 10px';
        card.style.display = 'flex';
        card.style.flexDirection = 'column';
        card.style.gap = '6px';

        const headingBtn = document.createElement('button');
        headingBtn.type = 'button';
        headingBtn.style.background = 'none';
        headingBtn.style.border = 'none';
        headingBtn.style.padding = '0';
        headingBtn.style.textAlign = 'left';
        headingBtn.style.cursor = 'pointer';
        headingBtn.style.color = 'var(--text-gold)';
        headingBtn.style.fontWeight = '700';
        headingBtn.style.fontSize = '13px';
        headingBtn.textContent = root.label;
        headingBtn.addEventListener('click', () => {
          activeNodePath = root.nodePath;
          expandedPaths.add(root.nodePath);
          if (root.ruleId !== null) {
            void openRuleByIdOrSlug(root.ruleId);
          }
          void renderAccordionTree(root.nodePath);
        });
        card.appendChild(headingBtn);

        const children = sublayers[idx] ?? [];
        if (children.length > 0) {
          const list = document.createElement('div');
          list.style.display = 'flex';
          list.style.flexDirection = 'column';
          list.style.gap = '3px';

          for (const child of children) {
            const link = document.createElement('button');
            link.type = 'button';
            link.style.background = 'none';
            link.style.border = 'none';
            link.style.padding = '1px 0';
            link.style.textAlign = 'left';
            link.style.cursor = 'pointer';
            link.style.color = 'var(--text-main)';
            link.style.fontSize = '12px';
            link.textContent = `• ${child.label}`;
            link.addEventListener('mouseenter', () => {
              link.style.color = 'var(--text-gold)';
            });
            link.addEventListener('mouseleave', () => {
              link.style.color = 'var(--text-main)';
            });
            link.addEventListener('click', () => {
              activeNodePath = child.nodePath;
              expandedPaths.add(root.nodePath);
              if (child.isFolder) {
                expandedPaths.add(child.nodePath);
              }
              if (child.ruleId !== null) {
                void openRuleByIdOrSlug(child.ruleId);
              }
              void renderAccordionTree(child.nodePath);
            });
            list.appendChild(link);
          }
          card.appendChild(list);
        }

        grid.appendChild(card);
      });

      readerPane.appendChild(grid);
      readerPane.scrollTop = 0;
    } catch {
      readerPane.textContent = 'Could not load Codex Home.';
    }
  }

  async function openRuleByIdOrSlug(
    idOrSlug: number | string,
    pushHistory = true
  ): Promise<void> {
    readerPane.textContent = 'Loading...';
    try {
      const { rule } = await api.getPf1eRule(idOrSlug);
      renderRuleDetail(rule, pushHistory);
    } catch {
      readerPane.textContent = 'Rule entry not found in Codex.';
    }
  }

  async function loadTreeChildren(parentPath: string): Promise<Pf1eCodexNode[]> {
    const cached = nodeCache.get(parentPath);
    if (cached) return cached;
    if (parentPath === '') {
      const res = (await api.getPf1eTree('', 2)) as {
        nodes: Pf1eCodexNode[];
        sublayers?: Record<string, Pf1eCodexNode[]>;
      };
      nodeCache.set('', res.nodes);
      if (res.sublayers) {
        for (const [k, v] of Object.entries(res.sublayers)) {
          nodeCache.set(k, v);
        }
      }
      return res.nodes;
    }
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

      if (depth > 0 && node.isFolder && node.childCount > 0) {
        const countBadge = document.createElement('span');
        countBadge.className = 'vtt-badge codex-tree-count';
        countBadge.textContent = String(node.childCount);
        row.appendChild(countBadge);
      }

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
            void openRuleByIdOrSlug(node.ruleId);
          }
          await renderAccordionTree();
          return;
        }

        if (node.ruleId !== null) {
          listPane
            .querySelectorAll('.codex-tree-row.active')
            .forEach((el) => el.classList.remove('active'));
          row.classList.add('active');
          void openRuleByIdOrSlug(node.ruleId);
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

  async function renderAccordionTree(scrollToPath?: string): Promise<void> {
    const roots = await loadTreeChildren('');
    listPane.textContent = '';

    // Always top-sorted Home entry
    const homeRow = document.createElement('div');
    homeRow.className = 'codex-tree-row';
    if (isHomeActive || activeNodePath === '__home__') {
      homeRow.classList.add('active');
    }
    homeRow.style.paddingLeft = '10px';
    homeRow.dataset.nodePath = '__home__';
    const homeLbl = document.createElement('span');
    homeLbl.className = 'codex-tree-label';
    homeLbl.textContent = 'Home';
    homeRow.appendChild(homeLbl);
    homeRow.addEventListener('click', () => {
      listPane
        .querySelectorAll('.codex-tree-row.active')
        .forEach((el) => el.classList.remove('active'));
      homeRow.classList.add('active');
      void openHomePage(true);
    });
    listPane.appendChild(homeRow);

    if (roots.length === 0) {
      return;
    }
    renderTreeNodes(roots, listPane, 0);
    if (scrollToPath) {
      const target = listPane.querySelector<HTMLElement>(
        `[data-node-path="${CSS.escape(scrollToPath)}"]`
      );
      target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }

  function renderResults(rules: Pf1eRuleSummary[], total: number): void {
    listPane.textContent = '';

    const headerBar = document.createElement('div');
    headerBar.className = 'codex-search-header';

    const countEl = document.createElement('div');
    countEl.className = 'vtt-status-text';
    countEl.textContent =
      rules.length === 0 ? 'No matching rules found.' : `Showing ${rules.length} of ${total}`;

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'mini-btn';
    clearBtn.textContent = 'Browse Tree';
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      triggerSearchNow();
    });

    headerBar.append(countEl, clearBtn);
    listPane.appendChild(headerBar);

    for (const r of rules) {
      const item = document.createElement('div');
      item.className = 'vtt-list-item';
      item.style.cursor = 'pointer';
      if (r.id === activeRuleId) item.classList.add('active');

      const title = document.createElement('span');
      title.textContent = r.title;
      title.style.flex = '1';
      title.style.minWidth = '0';
      title.style.overflow = 'hidden';
      title.style.textOverflow = 'ellipsis';
      title.style.whiteSpace = 'nowrap';

      const badge = document.createElement('span');
      badge.className = 'vtt-badge';
      badge.textContent = r.category;
      badge.style.flexShrink = '0';

      item.append(title, badge);
      item.addEventListener('click', () => {
        listPane
          .querySelectorAll('.vtt-list-item.active')
          .forEach((el) => el.classList.remove('active'));
        item.classList.add('active');
        void openRuleByIdOrSlug(r.id);
      });
      listPane.appendChild(item);
    }
  }

  async function refresh(scrollToPath?: string): Promise<void> {
    if (!runtime.currentUser) {
      listPane.textContent = 'Sign in to browse the PF1e Codex.';
      return;
    }
    if (!categoriesLoaded) {
      void loadCategories();
    }
    const q = searchInput.value.trim();
    try {
      if (!q) {
        await renderAccordionTree(scrollToPath);
        if (activeRuleId === null && !isHomeActive) {
          await openHomePage(true);
        }
        return;
      }
      const { rules, total } = await api.searchPf1eRules({
        q,
        category: categorySelect.value || undefined,
        limit: 60,
      });
      renderResults(rules, total);
    } catch {
      listPane.textContent = 'Could not load Codex entries.';
    }
  }

  function triggerSearchNow(): void {
    clearTimeout(searchTimer);
    void refresh();
  }

  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void refresh();
    }, 200);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      triggerSearchNow();
    }
  });

  searchBtn.addEventListener('click', triggerSearchNow);

  categorySelect.addEventListener('change', async () => {
    if (!searchInput.value.trim() && categorySelect.value) {
      const treeKey =
        CATEGORY_TO_TREE_KEY[categorySelect.value] ?? categorySelect.value;
      if (treeKey.includes('/')) {
        const parentKey = treeKey.split('/')[0];
        expandedPaths.add(parentKey);
        await loadTreeChildren(parentKey).catch(() => {});
      }
      expandedPaths.add(treeKey);
      await loadTreeChildren(treeKey).catch(() => {});
      await refresh(treeKey);
      return;
    }
    triggerSearchNow();
  });

  return {
    win,
    refresh,
    openRule: async (idOrSlug: number | string) => {
      win.setOpen(true);
      await openRuleByIdOrSlug(idOrSlug);
    },
  };
}
