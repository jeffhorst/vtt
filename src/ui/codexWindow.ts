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
  refresh: (scrollToPath?: string, invalidateCache?: boolean) => Promise<void>;
  openRule: (idOrSlug: number | string) => Promise<void>;
  openSearch: (query: string) => Promise<void>;
  onArchiveCreated: (ruleId: number, nodePath: string) => Promise<void>;
}

function makeHeadingsCollapsible(root: HTMLElement): void {
  const HEADING_LEVEL: Record<string, number> = {
    H2: 2,
    H3: 3,
    H4: 4,
    H5: 5,
    H6: 6,
  };

  function processContainer(container: HTMLElement): void {
    const children = Array.from(container.childNodes);
    const hasHeadingChild = children.some(
      (n) => n.nodeType === 1 && HEADING_LEVEL[(n as HTMLElement).tagName]
    );

    if (!hasHeadingChild) {
      for (const n of children) {
        if (n.nodeType === 1) {
          const el = n as HTMLElement;
          if (!el.classList.contains('breadcrumbs') && el.id !== 'toc_container') {
            processContainer(el);
          }
        }
      }
      return;
    }

    // Find the highest-level (smallest number) heading tag among direct children
    let minLevel = 7;
    for (const n of children) {
      if (n.nodeType === 1) {
        const lvl = HEADING_LEVEL[(n as HTMLElement).tagName];
        if (lvl && lvl < minLevel) minLevel = lvl;
      }
    }

    const fragment = document.createDocumentFragment();
    let currentBody: HTMLDivElement | null = null;

    for (const node of children) {
      const el = node.nodeType === 1 ? (node as HTMLElement) : null;
      const lvl = el ? HEADING_LEVEL[el.tagName] : undefined;

      if (el && lvl === minLevel) {
        const sec = document.createElement('div');
        sec.className = 'codex-sec collapsed';

        const chevron = document.createElement('span');
        chevron.className = 'codex-sec-chevron';
        chevron.textContent = '▸';
        el.classList.add('codex-sec-heading');
        el.prepend(chevron);

        const body = document.createElement('div');
        body.className = 'codex-sec-body';

        el.addEventListener('click', (e) => {
          if ((e.target as HTMLElement | null)?.closest('a')) return;
          const isCollapsed = sec.classList.toggle('collapsed');
          chevron.textContent = isCollapsed ? '▸' : '▾';
        });

        sec.append(el, body);
        fragment.appendChild(sec);
        currentBody = body;
      } else if (currentBody) {
        currentBody.appendChild(node);
      } else {
        fragment.appendChild(node);
      }
    }

    container.replaceChildren(fragment);

    // Recursively process any sub-headings inside each created section body
    for (const secBody of Array.from(
      container.querySelectorAll<HTMLElement>(':scope > .codex-sec > .codex-sec-body')
    )) {
      processContainer(secBody);
    }
  }

  processContainer(root);
}

const SAFE_URL_RE =
  /^(?:\/|#|https?:\/\/|mailto:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;

const BLOCKED_TAGS_SELECTOR =
  'script, style, iframe, object, embed, form, input, button, textarea, select, svg, math, base, meta, link, template, noscript';

export function populateSanitizedHtml(target: HTMLElement, rawHtml: string): void {
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  doc.querySelectorAll(BLOCKED_TAGS_SELECTOR).forEach((el) => el.remove());

  const elements = doc.body.querySelectorAll('*');
  for (const el of elements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (
        name.startsWith('on') ||
        name === 'srcdoc' ||
        name === 'formaction' ||
        name === 'xmlns'
      ) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action') {
        // Strip ASCII control chars / whitespace that browsers ignore in protocol parsing
        const normalized = val.replace(/[\u0000-\u0020]+/g, '');
        if (normalized && !SAFE_URL_RE.test(normalized)) {
          el.removeAttribute(attr.name);
        }
      }
    }
    if (el.tagName === 'A' && el.getAttribute('target') === '_blank') {
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }

  target.replaceChildren(...Array.from(doc.body.childNodes));
  makeHeadingsCollapsible(target);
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
  onImportBestiary?: (rule: Pf1eRuleDetail, category: 'npc' | 'mob') => Promise<void>;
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
  homeBtn.title = 'Codex Home';

  navGroup.append(backBtn, fwdBtn, homeBtn);

  const CODEX_FONT_KEY = 'vtt-codex-font-size';
  let savedFontSize = 13;
  try {
    const rawFs = Number(localStorage.getItem(CODEX_FONT_KEY));
    if (Number.isFinite(rawFs) && rawFs >= 10 && rawFs <= 24) {
      savedFontSize = rawFs;
    }
  } catch {
    // ignore storage errors
  }

  const fontGroup = document.createElement('div');
  fontGroup.className = 'panel-row codex-font-group';
  fontGroup.title = 'Codex text size';

  const fontLabel = document.createElement('span');
  fontLabel.className = 'panel-label';
  fontLabel.textContent = 'Aa';
  fontLabel.style.fontSize = '13px';

  const fontSlider = document.createElement('input');
  fontSlider.type = 'range';
  fontSlider.min = '10';
  fontSlider.max = '24';
  fontSlider.step = '1';
  fontSlider.value = String(savedFontSize);
  fontSlider.className = 'paint-slider';
  fontSlider.style.width = '84px';

  const fontVal = document.createElement('span');
  fontVal.className = 'vtt-status-text';
  fontVal.style.minWidth = '28px';
  fontVal.style.textAlign = 'right';
  fontVal.textContent = `${savedFontSize}px`;

  fontGroup.append(fontLabel, fontSlider, fontVal);

  const searchGroup = document.createElement('div');
  searchGroup.className = 'panel-row codex-search-group';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'vtt-input';
  searchInput.style.width = '140px';

  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = 'mini-btn';
  searchBtn.textContent = 'Search';

  searchGroup.append(searchInput, searchBtn);
  controlsRow.append(navGroup, fontGroup, searchGroup);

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
  readerPane.style.fontSize = `${savedFontSize}px`;
  readerPane.textContent = 'Select a rule entry to read.';

  fontSlider.addEventListener('input', () => {
    const px = Number(fontSlider.value) || 13;
    readerPane.style.fontSize = `${px}px`;
    fontVal.textContent = `${px}px`;
    try {
      localStorage.setItem(CODEX_FONT_KEY, String(px));
    } catch {
      // ignore storage errors
    }
  });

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
    if (rule.category === 'bestiary' && (runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin)) {
      header.style.flexDirection = 'row';
      header.style.justifyContent = 'space-between';
      header.style.alignItems = 'flex-start';
      header.style.gap = '8px';

      const bestiaryBtns = document.createElement('div');
      bestiaryBtns.className = 'panel-row';
      bestiaryBtns.style.gap = '6px';
      bestiaryBtns.style.flexShrink = '0';

      for (const [cat, label] of [
        ['npc', '+ NPC'],
        ['mob', '+ Mob'],
      ] as const) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mini-btn';
        btn.textContent = label;
        btn.title = `Create ${cat.toUpperCase()} in Menu > Actors from this Bestiary entry`;
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const prev = btn.textContent;
          btn.textContent = '...';
          try {
            if (callbacks.onImportBestiary) {
              await callbacks.onImportBestiary(rule, cat);
            } else {
              await api.importBestiaryCharacter(
                rule.id,
                cat,
                cat === 'mob' ? runtime.activeSceneId : undefined
              );
            }
            btn.textContent = 'Added ✓';
            setTimeout(() => {
              btn.textContent = prev;
              btn.disabled = false;
            }, 900);
          } catch {
            btn.textContent = prev;
            btn.disabled = false;
          }
        });
        bestiaryBtns.appendChild(btn);
      }

      header.append(titleWrap, bestiaryBtns);
    } else if (
      rule.category === 'archive' &&
      (runtime.currentUser?.role === 'gm' || runtime.currentUser?.isAdmin)
    ) {
      header.style.flexDirection = 'row';
      header.style.justifyContent = 'space-between';
      header.style.alignItems = 'flex-start';
      header.style.gap = '8px';

      const archiveId = Math.abs(rule.id);
      const archBtns = document.createElement('div');
      archBtns.className = 'panel-row';
      archBtns.style.gap = '6px';
      archBtns.style.flexShrink = '0';

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'mini-btn';
      renameBtn.textContent = 'Rename';
      renameBtn.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'vtt-input';
        input.style.minWidth = '180px';
        input.value = rule.title;

        let done = false;
        const finish = async (save: boolean) => {
          if (done) return;
          done = true;
          const next = input.value.trim();
          if (save && next && next !== rule.title) {
            try {
              await api.renameChatArchive(archiveId, next);
              rule.title = next;
              await refresh(undefined, true);
            } catch {
              // ignore rename error
            }
          }
          renderRuleDetail(rule, false);
        };

        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            void finish(true);
          } else if (ev.key === 'Escape') {
            void finish(false);
          }
        });
        input.addEventListener('blur', () => {
          void finish(true);
        });

        titleWrap.replaceChild(input, titleEl);
        input.focus();
        input.select();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'Delete';
      delBtn.title = 'Delete this archived session';
      delBtn.addEventListener('click', async () => {
        delBtn.disabled = true;
        try {
          await api.deleteChatArchive(archiveId);
          activeRuleId = null;
          activeNodePath = 'archive';
          await refresh('archive', true);
          renderArchiveSectionOverview();
        } catch {
          delBtn.disabled = false;
        }
      });

      archBtns.append(renameBtn, delBtn);
      header.append(titleWrap, archBtns);
    } else {
      header.appendChild(titleWrap);
    }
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

  function renderArchiveSectionOverview(): void {
    isHomeActive = false;
    activeRuleId = null;
    activeNodePath = 'archive';
    readerPane.textContent = '';

    const header = document.createElement('div');
    header.className = 'codex-reader-header';
    const titleEl = document.createElement('h3');
    titleEl.className = 'codex-reader-title';
    titleEl.textContent = 'Game Night Archives';
    header.appendChild(titleEl);
    readerPane.appendChild(header);

    const children = nodeCache.get('archive') ?? [];
    if (children.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'vtt-status-text';
      empty.textContent =
        'No archived sessions yet. Click Archive in Menu > Chat to save a game night chat log here.';
      readerPane.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'vtt-list';
    for (const child of children) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';
      row.style.cursor = 'pointer';
      const lbl = document.createElement('span');
      lbl.className = 'u-truncate';
      lbl.textContent = child.label;
      const badge = document.createElement('span');
      badge.className = 'vtt-badge';
      badge.textContent = 'Open';
      row.append(lbl, badge);
      row.addEventListener('click', () => {
        if (child.ruleId !== null) {
          activeNodePath = child.nodePath;
          void openRuleByIdOrSlug(child.ruleId);
          void renderAccordionTree();
        }
      });
      list.appendChild(row);
    }
    readerPane.appendChild(list);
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
      grid.className = 'codex-home-grid';

      roots.forEach((root, idx) => {
        const card = document.createElement('div');
        card.className = 'lobby-subcard codex-home-card';

        const headingBtn = document.createElement('button');
        headingBtn.type = 'button';
        headingBtn.className = 'codex-home-heading';
        headingBtn.textContent = root.label;
        headingBtn.addEventListener('click', () => {
          activeNodePath = root.nodePath;
          expandedPaths.add(root.nodePath);
          if (root.nodePath === 'archive') {
            renderArchiveSectionOverview();
          } else if (root.ruleId !== null) {
            void openRuleByIdOrSlug(root.ruleId);
          }
          void renderAccordionTree(root.nodePath);
        });
        card.appendChild(headingBtn);

        const children = sublayers[idx] ?? [];
        if (children.length > 0) {
          const list = document.createElement('div');
          list.className = 'codex-tree-children';

          for (const child of children) {
            const link = document.createElement('button');
            link.type = 'button';
            link.className = 'codex-home-link';
            link.textContent = `• ${child.label}`;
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
          if (node.nodePath === 'archive') {
            renderArchiveSectionOverview();
          } else if (node.ruleId !== null) {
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
          if (children.length === 0 && node.nodePath === 'archive') {
            const emptyEl = document.createElement('div');
            emptyEl.className = 'vtt-status-text';
            emptyEl.style.padding = '4px 10px';
            emptyEl.style.paddingLeft = `${24 + depth * 14}px`;
            emptyEl.textContent = 'No archived sessions yet';
            childrenWrap.appendChild(emptyEl);
          } else {
            renderTreeNodes(children, childrenWrap, depth + 1);
          }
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
      title.className = 'u-truncate';
      title.textContent = r.title;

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

  async function refresh(
    scrollToPath?: string,
    invalidateCache = false
  ): Promise<void> {
    if (!runtime.currentUser) {
      listPane.textContent = 'Sign in to browse the PF1e Codex.';
      return;
    }
    if (invalidateCache) {
      nodeCache.clear();
      await loadTreeChildren('');
      await Promise.all(
        Array.from(expandedPaths).map((p) =>
          loadTreeChildren(p).catch(() => [] as Pf1eCodexNode[])
        )
      );
    }
    const q = searchInput.value.trim();
    try {
      if (!q) {
        await renderAccordionTree(scrollToPath);
        if (invalidateCache && isHomeActive) {
          await openHomePage(false);
        } else if (invalidateCache && activeNodePath === 'archive' && activeRuleId === null) {
          renderArchiveSectionOverview();
        } else if (activeRuleId === null && !isHomeActive && activeNodePath !== 'archive') {
          await openHomePage(true);
        }
        return;
      }
      const { rules, total } = await api.searchPf1eRules({
        q,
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

  return {
    win,
    refresh,
    openRule: async (idOrSlug: number | string) => {
      win.setOpen(true);
      await openRuleByIdOrSlug(idOrSlug);
    },
    openSearch: async (query: string) => {
      win.setOpen(true);
      searchInput.value = query.trim();
      await refresh();
    },
    onArchiveCreated: async (ruleId: number, nodePath: string) => {
      expandedPaths.add('archive');
      activeNodePath = nodePath;
      await refresh(nodePath, true);
      if (win.state.open) {
        await openRuleByIdOrSlug(ruleId);
        await renderAccordionTree(nodePath);
      }
    },
  };
}
