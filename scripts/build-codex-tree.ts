import { pf1eDb } from '../server/pf1eDb.js';

interface RuleRow {
  id: number;
  slug: string;
  title: string;
  category: string;
  content_html: string;
  structured_json: string;
}

interface NodeDraft {
  parentPath: string;
  nodePath: string;
  label: string;
  isFolder: boolean;
  ruleId: number | null;
  sortOrder: number;
}

const ARCANE_CLASSES = new Set([
  'sorcerer',
  'wizard',
  'sorcerer/wizard',
  'bard',
  'magus',
  'summoner',
  'unchained summoner',
  'witch',
  'bloodrager',
  'arcanist',
  'skald',
  'red mantis assassin',
]);

const DIVINE_CLASSES = new Set([
  'cleric',
  'oracle',
  'cleric/oracle',
  'druid',
  'paladin',
  'ranger',
  'inquisitor',
  'antipaladin',
  'shaman',
  'hunter',
  'warpriest',
  'adept',
]);

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCaseSlug(segment: string): string {
  return segment
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function formatSpellLevel(lvl: number): string {
  if (lvl === 0) return '0th (Cantrips / Orisons)';
  if (lvl === 1) return '1st';
  if (lvl === 2) return '2nd';
  if (lvl === 3) return '3rd';
  return `${lvl}th`;
}

function parseSpellMetadata(contentHtml: string): {
  kind: 'spell';
  traditions: string[];
  levelsByTradition: Record<string, number[]>;
} | null {
  const text = stripHtml(contentHtml);
  const levelMatch = text.match(
    /\bLevel\s+([a-z/,\s\d()-]+?)(?:\s+(?:Casting Time|Components|Effect|Target|Area|Range|Duration|Saving Throw|Spell Resistance|DESCRIPTION)\b|$)/i
  );
  if (!levelMatch) return null;

  const levelsByTradition: Record<string, Set<number>> = {
    arcane: new Set(),
    divine: new Set(),
  };

  const parts = levelMatch[1].split(',');
  for (const part of parts) {
    const m = part.trim().match(/^([a-z/\s-]+?)\s+(\d+)\b/i);
    if (!m) continue;
    const cls = m[1].trim().toLowerCase();
    const lvl = Number(m[2]);
    if (!Number.isInteger(lvl) || lvl < 0 || lvl > 9) continue;

    if (ARCANE_CLASSES.has(cls)) {
      levelsByTradition.arcane.add(lvl);
    } else if (DIVINE_CLASSES.has(cls)) {
      levelsByTradition.divine.add(lvl);
    } else {
      // Handle combined forms like "sorcerer/wizard" or "cleric/oracle/druid"
      for (const sub of cls.split('/')) {
        const s = sub.trim();
        if (ARCANE_CLASSES.has(s)) levelsByTradition.arcane.add(lvl);
        if (DIVINE_CLASSES.has(s)) levelsByTradition.divine.add(lvl);
      }
    }
  }

  const traditions: string[] = [];
  const resultLevels: Record<string, number[]> = {};
  for (const t of ['arcane', 'divine']) {
    if (levelsByTradition[t].size > 0) {
      traditions.push(t);
      resultLevels[t] = Array.from(levelsByTradition[t]).sort((a, b) => a - b);
    }
  }

  if (traditions.length === 0) return null;
  return { kind: 'spell', traditions, levelsByTradition: resultLevels };
}

const CREATURE_TYPES: Array<[RegExp, string]> = [
  [/\bmonstrous humanoid\b/i, 'Monstrous Humanoids'],
  [/\bmagical beast\b/i, 'Magical Beasts'],
  [/\baberration\b/i, 'Aberrations'],
  [/\banimal\b/i, 'Animals'],
  [/\bconstruct\b/i, 'Constructs'],
  [/\bdragon\b/i, 'Dragons'],
  [/\bfey\b/i, 'Fey'],
  [/\bhumanoid\b/i, 'Humanoids'],
  [/\booze\b/i, 'Oozes'],
  [/\boutsider\b/i, 'Outsiders'],
  [/\bplant\b/i, 'Plants'],
  [/\bundead\b/i, 'Undead'],
  [/\bvermin\b/i, 'Vermin'],
];

const TERRAIN_KEYWORDS: Array<[RegExp, string]> = [
  [/\baquatic|ocean|sea|water\b/i, 'Aquatic'],
  [/\bcoast|coastline|shore|beach\b/i, 'Coastline'],
  [/\bdesert\b/i, 'Desert'],
  [/\bforest|jungle|woods\b/i, 'Forest & Jungle'],
  [/\bhill\b/i, 'Hills'],
  [/\bmarsh|swamp|bog|wetland\b/i, 'Marsh & Swamp'],
  [/\bmountain\b/i, 'Mountain'],
  [/\bplain|grassland|savanna|tundra\b/i, 'Plains'],
  [/\bruin\b/i, 'Ruins'],
  [/\bunderground|cavern|dungeon|cave|darklands\b/i, 'Underground'],
  [/\burban|city|town|settlement\b/i, 'Urban'],
  [/\bsky|air\b/i, 'Sky'],
  [/\bplane|abyss|hell|astral|ethereal|extraplanar|elysium|nirvana|limbo|shadow\b/i, 'Planar'],
  [/\bany\b/i, 'Any'],
];

function parseCrSortValue(cr: string): number {
  if (cr.includes('/')) {
    const [a, b] = cr.split('/').map(Number);
    return b ? a / b : 0;
  }
  const n = Number(cr);
  return Number.isFinite(n) ? n : 999;
}

function parseMonsterMetadata(slug: string, contentHtml: string): {
  kind: 'monster';
  cr?: string;
  crSort?: number;
  creatureType?: string;
  terrains: string[];
} | null {
  const text = stripHtml(contentHtml);
  const crMatch = text.match(/\bCR\s+([\d]+(?:\/[\d]+)?)\b/);
  const envMatch = text.match(
    /\bEnvironment\s+([a-zA-Z0-9,\s()-]+?)(?:\s+(?:Organization|Treasure|SPECIAL ABILITIES|ECOLOGY)\b|$)/i
  );

  // If it doesn't look like a monster statblock and isn't under monster-listings, skip
  if (!crMatch && !slug.startsWith('bestiary/monster-listings/')) {
    return null;
  }

  let creatureType: string | undefined;
  // Check statblock alignment/size/type line near CR
  const typeArea = crMatch
    ? text.slice(crMatch.index ?? 0, (crMatch.index ?? 0) + 250)
    : text.slice(0, 400);
  for (const [re, label] of CREATURE_TYPES) {
    if (re.test(typeArea)) {
      creatureType = label;
      break;
    }
  }
  if (!creatureType && slug.startsWith('bestiary/monster-listings/')) {
    const seg = slug.split('/')[2];
    if (seg && seg !== 'templates') {
      creatureType = titleCaseSlug(seg);
    }
  }

  const terrains = new Set<string>();
  if (envMatch) {
    const envText = envMatch[1];
    for (const [re, label] of TERRAIN_KEYWORDS) {
      if (re.test(envText)) {
        terrains.add(label);
      }
    }
  }

  if (!crMatch && !creatureType && terrains.size === 0) return null;

  return {
    kind: 'monster',
    cr: crMatch?.[1],
    crSort: crMatch ? parseCrSortValue(crMatch[1]) : undefined,
    creatureType,
    terrains: Array.from(terrains),
  };
}

function main(): void {
  const rows = pf1eDb
    .prepare(
      `SELECT id, slug, title, category, content_html, structured_json
       FROM pf1e_rules
       ORDER BY id ASC`
    )
    .all() as RuleRow[];

  const slugToRule = new Map<string, RuleRow>();
  for (const r of rows) {
    slugToRule.set(r.slug, r);
  }

  const nodes = new Map<string, NodeDraft>();

  function ensureNode(draft: NodeDraft): void {
    const existing = nodes.get(draft.nodePath);
    if (!existing) {
      nodes.set(draft.nodePath, draft);
      return;
    }
    // Prefer real ruleId and folder=true if merged
    if (draft.ruleId !== null && existing.ruleId === null) {
      existing.ruleId = draft.ruleId;
    }
    if (draft.isFolder) {
      existing.isFolder = true;
    }
    if (draft.sortOrder < existing.sortOrder) {
      existing.sortOrder = draft.sortOrder;
    }
  }

  // Top-level roots
  const TOP_LEVEL: Array<{
    key: string;
    label: string;
    sort: number;
    rootSlug?: string;
  }> = [
    { key: 'basics', label: 'Basics', sort: 10, rootSlug: 'basics-ability-scores' },
    { key: 'races', label: 'Races', sort: 20, rootSlug: 'races' },
    { key: 'traits', label: 'Traits', sort: 30, rootSlug: 'traits' },
    { key: 'classes', label: 'Classes', sort: 40, rootSlug: 'classes' },
    { key: 'feats', label: 'Feats', sort: 50, rootSlug: 'feats' },
    { key: 'skills', label: 'Skills', sort: 60, rootSlug: 'skills' },
    { key: 'equipment', label: 'Equipment', sort: 70, rootSlug: 'equipment' },
    { key: 'magic-items', label: 'Magic Items', sort: 75, rootSlug: 'magic-items' },
    { key: 'magic', label: 'Magic', sort: 80, rootSlug: 'magic' },
    { key: 'bestiary', label: 'Bestiary', sort: 90, rootSlug: 'bestiary' },
    { key: 'gamemastering', label: 'Gamemastering', sort: 100, rootSlug: 'gamemastering' },
    {
      key: 'alternative-rule-systems',
      label: 'Alternative Rule Systems',
      sort: 110,
      rootSlug: 'alternative-rule-systems',
    },
    {
      key: 'alignment-description',
      label: 'Alignment & Description',
      sort: 120,
      rootSlug: 'alignment-description',
    },
  ];

  const categoryToTopKey = new Map<string, string>([
    ['basics-ability-scores', 'basics'],
    ['races', 'races'],
    ['traits', 'traits'],
    ['classes', 'classes'],
    ['feats', 'feats'],
    ['skills', 'skills'],
    ['equipment', 'equipment'],
    ['magic-items', 'magic-items'],
    ['magic', 'magic'],
    ['bestiary', 'bestiary'],
    ['gamemastering', 'gamemastering'],
    ['alternative-rule-systems', 'alternative-rule-systems'],
    ['alignment-description', 'alignment-description'],
  ]);

  for (const top of TOP_LEVEL) {
    const rootRule = top.rootSlug ? slugToRule.get(top.rootSlug) : undefined;
    ensureNode({
      parentPath: '',
      nodePath: top.key,
      label: top.label,
      isFolder: true,
      ruleId: rootRule?.id ?? null,
      sortOrder: top.sort,
    });
  }

  // Magic -> Tradition -> Arcane / Divine
  ensureNode({
    parentPath: 'magic',
    nodePath: 'magic/tradition',
    label: 'Tradition',
    isFolder: true,
    ruleId: null,
    sortOrder: 1,
  });
  ensureNode({
    parentPath: 'magic/tradition',
    nodePath: 'magic/tradition/arcane',
    label: 'Arcane',
    isFolder: true,
    ruleId: null,
    sortOrder: 1,
  });
  ensureNode({
    parentPath: 'magic/tradition',
    nodePath: 'magic/tradition/divine',
    label: 'Divine',
    isFolder: true,
    ruleId: null,
    sortOrder: 2,
  });

  // Bestiary -> Alphabetically / Challenge Rating / Terrain / Type / Rules & NPCs
  ensureNode({
    parentPath: 'bestiary',
    nodePath: 'bestiary/alpha',
    label: 'Alphabetically',
    isFolder: true,
    ruleId: null,
    sortOrder: 1,
  });
  ensureNode({
    parentPath: 'bestiary',
    nodePath: 'bestiary/cr',
    label: 'Challenge Rating',
    isFolder: true,
    ruleId: slugToRule.get('bestiary/bestiary-hub/monsters-by-cr')?.id ?? null,
    sortOrder: 2,
  });
  ensureNode({
    parentPath: 'bestiary',
    nodePath: 'bestiary/terrain',
    label: 'Terrain',
    isFolder: true,
    ruleId: slugToRule.get('bestiary/bestiary-hub/monsters-by-terrain')?.id ?? null,
    sortOrder: 3,
  });
  ensureNode({
    parentPath: 'bestiary',
    nodePath: 'bestiary/type',
    label: 'Type',
    isFolder: true,
    ruleId: slugToRule.get('bestiary/monster-listings')?.id ?? null,
    sortOrder: 4,
  });
  ensureNode({
    parentPath: 'bestiary',
    nodePath: 'bestiary/other',
    label: 'Rules, Templates & NPCs',
    isFolder: true,
    ruleId: null,
    sortOrder: 5,
  });

  const updateStructuredStmt = pf1eDb.prepare(
    `UPDATE pf1e_rules SET structured_json = ? WHERE id = ?`
  );

  let spellsParsed = 0;
  let monstersParsed = 0;

  pf1eDb.exec('BEGIN');
  try {
    for (const row of rows) {
      const topKey = categoryToTopKey.get(row.category) ?? 'basics';

      // Special handling: Magic spells
      if (row.slug.startsWith('magic/all-spells/') && row.slug.split('/').length >= 4) {
        const parsed = parseSpellMetadata(row.content_html);
        if (parsed) {
          spellsParsed++;
          let existingStructured: Record<string, unknown> = {};
          try {
            existingStructured = JSON.parse(row.structured_json || '{}') as Record<string, unknown>;
          } catch {
            existingStructured = {};
          }
          if (existingStructured.kind !== 'spell') {
            updateStructuredStmt.run(JSON.stringify(parsed), row.id);
          }

          for (const trad of parsed.traditions) {
            const levels = parsed.levelsByTradition[trad] ?? [];
            for (const lvl of levels) {
              const lvlKey = `magic/tradition/${trad}/lvl-${lvl}`;
              ensureNode({
                parentPath: `magic/tradition/${trad}`,
                nodePath: lvlKey,
                label: formatSpellLevel(lvl),
                isFolder: true,
                ruleId: null,
                sortOrder: lvl,
              });
              ensureNode({
                parentPath: lvlKey,
                nodePath: `${lvlKey}/${row.id}`,
                label: row.title,
                isFolder: false,
                ruleId: row.id,
                sortOrder: 0,
              });
            }
          }
          continue;
        }
      }

      // Special handling: Bestiary monsters
      if (row.category === 'bestiary') {
        if (row.slug === 'bestiary') continue;
        const parsed = parseMonsterMetadata(row.slug, row.content_html);
        if (parsed && parsed.cr) {
          monstersParsed++;
          let existingStructured: Record<string, unknown> = {};
          try {
            existingStructured = JSON.parse(row.structured_json || '{}') as Record<string, unknown>;
          } catch {
            existingStructured = {};
          }
          if (existingStructured.kind !== 'monster') {
            updateStructuredStmt.run(JSON.stringify(parsed), row.id);
          }

          // 1) Alphabetically
          const firstChar = row.title.trim().charAt(0).toUpperCase();
          const letter = /[A-Z]/.test(firstChar) ? firstChar : '#';
          const alphaFolder = `bestiary/alpha/${letter}`;
          ensureNode({
            parentPath: 'bestiary/alpha',
            nodePath: alphaFolder,
            label: letter,
            isFolder: true,
            ruleId: null,
            sortOrder: letter === '#' ? 0 : letter.charCodeAt(0),
          });
          ensureNode({
            parentPath: alphaFolder,
            nodePath: `${alphaFolder}/${row.id}`,
            label: row.title,
            isFolder: false,
            ruleId: row.id,
            sortOrder: 0,
          });

          // 2) Challenge Rating
          const crVal = parsed.cr;
          const crFolder = `bestiary/cr/${crVal.replace('/', '-')}`;
          ensureNode({
            parentPath: 'bestiary/cr',
            nodePath: crFolder,
            label: `CR ${crVal}`,
            isFolder: true,
            ruleId: null,
            sortOrder: Math.round((parsed.crSort ?? 999) * 100),
          });
          ensureNode({
            parentPath: crFolder,
            nodePath: `${crFolder}/${row.id}`,
            label: row.title,
            isFolder: false,
            ruleId: row.id,
            sortOrder: 0,
          });

          // 3) Terrain
          for (const terrain of parsed.terrains) {
            const tKey = terrain.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const tFolder = `bestiary/terrain/${tKey}`;
            ensureNode({
              parentPath: 'bestiary/terrain',
              nodePath: tFolder,
              label: terrain,
              isFolder: true,
              ruleId: null,
              sortOrder: 0,
            });
            ensureNode({
              parentPath: tFolder,
              nodePath: `${tFolder}/${row.id}`,
              label: row.title,
              isFolder: false,
              ruleId: row.id,
              sortOrder: 0,
            });
          }

          // 4) Type
          if (parsed.creatureType) {
            const typeKey = parsed.creatureType.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const typeFolder = `bestiary/type/${typeKey}`;
            ensureNode({
              parentPath: 'bestiary/type',
              nodePath: typeFolder,
              label: parsed.creatureType,
              isFolder: true,
              ruleId: null,
              sortOrder: 0,
            });
            ensureNode({
              parentPath: typeFolder,
              nodePath: `${typeFolder}/${row.id}`,
              label: row.title,
              isFolder: false,
              ruleId: row.id,
              sortOrder: 0,
            });
          }
          continue;
        }

        // Non-statblock bestiary pages (rules, templates, NPCs, hubs)
        const segments = row.slug.split('/').slice(1);
        let parent = 'bestiary/other';
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          const curPath = `${parent}/${seg}`;
          const isLast = i === segments.length - 1;
          const segSlug = ['bestiary', ...segments.slice(0, i + 1)].join('/');
          const segRule = slugToRule.get(segSlug);
          ensureNode({
            parentPath: parent,
            nodePath: curPath,
            label: isLast ? row.title : segRule?.title ?? titleCaseSlug(seg),
            isFolder: !isLast,
            ruleId: isLast ? row.id : segRule?.id ?? null,
            sortOrder: 0,
          });
          parent = curPath;
        }
        continue;
      }

      // Generic slug-hierarchy builder for all other categories
      const parts = row.slug.split('/');
      // Skip the root category page itself (already created as top-level)
      if (parts.length <= 1) continue;

      const subParts = parts.slice(1);
      let parent = topKey;
      for (let i = 0; i < subParts.length; i++) {
        const seg = subParts[i];
        const curPath = `${parent}/${seg}`;
        const isLast = i === subParts.length - 1;
        const partialSlug = [parts[0], ...subParts.slice(0, i + 1)].join('/');
        const partialRule = slugToRule.get(partialSlug);
        ensureNode({
          parentPath: parent,
          nodePath: curPath,
          label: isLast ? row.title : partialRule?.title ?? titleCaseSlug(seg),
          isFolder: !isLast,
          ruleId: isLast ? row.id : partialRule?.id ?? null,
          sortOrder: 10,
        });
        parent = curPath;
      }
    }

    // Compute child counts and mark any node with children as isFolder = true
    const childCounts = new Map<string, number>();
    for (const node of nodes.values()) {
      if (node.parentPath !== '') {
        childCounts.set(node.parentPath, (childCounts.get(node.parentPath) ?? 0) + 1);
      }
    }
    for (const node of nodes.values()) {
      const count = childCounts.get(node.nodePath) ?? 0;
      if (count > 0) {
        node.isFolder = true;
      }
    }

    pf1eDb.exec('DELETE FROM pf1e_codex_nodes;');
    const insertNode = pf1eDb.prepare(
      `INSERT INTO pf1e_codex_nodes (parent_path, node_path, label, is_folder, rule_id, sort_order, child_count)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    for (const node of nodes.values()) {
      const count = childCounts.get(node.nodePath) ?? 0;
      insertNode.run(
        node.parentPath,
        node.nodePath,
        node.label,
        node.isFolder ? 1 : 0,
        node.ruleId,
        node.sortOrder,
        count
      );
    }

    pf1eDb.exec('COMMIT');
    console.log({
      totalRules: rows.length,
      totalNodes: nodes.size,
      spellsParsed,
      monstersParsed,
    });
  } catch (err) {
    pf1eDb.exec('ROLLBACK');
    throw err;
  }
}

main();
