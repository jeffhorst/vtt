import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PF1E_DB_PATH = path.resolve(process.cwd(), 'data', 'pf1e.sqlite');
const HL_DATA_DIR =
  process.env.HL_DATA_DIR || 'C:\\ProgramData\\Hero Lab\\data\\pathfinder';

const PAIZO_SKU_TO_BOOK: Record<string, string> = {
  PZO1110: 'Core Rulebook',
  PZO1111: 'Core Rulebook',
  PZO1112: 'Bestiary 1',
  PZO1114: 'GameMastery Guide',
  PZO1115: "Advanced Player's Guide",
  PZO1116: 'Bestiary 2',
  PZO1117: 'Ultimate Magic',
  PZO1118: 'Ultimate Combat',
  PZO1120: 'Bestiary 3',
  PZO1121: 'Advanced Race Guide',
  PZO1123: 'Ultimate Equipment',
  PZO1124: 'NPC Codex',
  PZO1125: 'Ultimate Campaign',
  PZO1126: 'Mythic Adventures',
  PZO1127: 'Bestiary 4',
  PZO1129: 'Advanced Class Guide',
  PZO1130: 'Pathfinder Unchained',
  PZO1131: 'Monster Codex',
  PZO1132: 'Occult Adventures',
  PZO1133: 'Bestiary 5',
  PZO1134: 'Ultimate Intrigue',
  PZO1135: 'Horror Adventures',
  PZO1136: 'Villain Codex',
  PZO1137: 'Bestiary 6',
  PZO1138: "Adventurer's Guide",
  PZO1140: 'Ultimate Wilderness',
  PZO1141: 'Planar Adventures',
};

const KNOWN_BOOKS: Array<[RegExp, string]> = [
  [/Core Rulebook/i, 'Core Rulebook'],
  [/Advanced Player'?s Guide/i, "Advanced Player's Guide"],
  [/Advanced Race Guide/i, 'Advanced Race Guide'],
  [/Advanced Class Guide/i, 'Advanced Class Guide'],
  [/Ultimate Magic/i, 'Ultimate Magic'],
  [/Ultimate Combat/i, 'Ultimate Combat'],
  [/Ultimate Equipment/i, 'Ultimate Equipment'],
  [/Ultimate Campaign/i, 'Ultimate Campaign'],
  [/Ultimate Intrigue/i, 'Ultimate Intrigue'],
  [/Ultimate Wilderness/i, 'Ultimate Wilderness'],
  [/Pathfinder Unchained/i, 'Pathfinder Unchained'],
  [/Occult Adventures/i, 'Occult Adventures'],
  [/Horror Adventures/i, 'Horror Adventures'],
  [/Mythic Adventures/i, 'Mythic Adventures'],
  [/Planar Adventures/i, 'Planar Adventures'],
  [/Adventurer'?s Guide/i, "Adventurer's Guide"],
  [/GameMastery Guide/i, 'GameMastery Guide'],
  [/NPC Codex/i, 'NPC Codex'],
  [/Monster Codex/i, 'Monster Codex'],
  [/Villain Codex/i, 'Villain Codex'],
  [/Bestiary 6/i, 'Bestiary 6'],
  [/Bestiary 5/i, 'Bestiary 5'],
  [/Bestiary 4/i, 'Bestiary 4'],
  [/Bestiary 3/i, 'Bestiary 3'],
  [/Bestiary 2/i, 'Bestiary 2'],
  [/Bestiary\b/i, 'Bestiary 1'],
  [/Inner Sea World Guide/i, 'Inner Sea World Guide'],
  [/Inner Sea Gods/i, 'Inner Sea Gods'],
  [/Inner Sea Races/i, 'Inner Sea Races'],
  [/Inner Sea Magic/i, 'Inner Sea Magic'],
  [/Player Companion/i, 'Player Companion'],
  [/Campaign Setting/i, 'Campaign Setting'],
  [/Adventure Path/i, 'Adventure Path'],
];

const THIRD_PARTY_RE =
  /(?:3pp|3rd-party|third-party|kobold-press|-kp\b|petersen-games|-tohc\b|tome-of-horrors|frog-god|dreamscarred|rogue-genius|rite-publishing|legendary-games|drop-dead|alluria|green-ronin|aaw|4-winds|necromancer-games|super-genius|flaming-crab|everyman-gaming|purple-duck|little-red-goblin|spheres-of-power)/i;

function decodeHtml(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#8217;/gi, "'")
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;/gi, '-')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) =>
      String.fromCharCode(parseInt(h, 16))
    );
}

function stripTags(html: string): string {
  return decodeHtml(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<sup[\s\S]*?<\/sup>/gi, '')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePriceGp(text: string): number | null {
  const m = text.match(/([\d,]+(?:\.\d+)?)\s*(pp|gp|sp|cp)\b/i);
  if (!m) return null;
  const val = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(val)) return null;
  const unit = m[2].toLowerCase();
  if (unit === 'pp') return val * 10;
  if (unit === 'gp') return val;
  if (unit === 'sp') return Math.round(val * 10) / 100;
  if (unit === 'cp') return Math.round(val) / 100;
  return val;
}

function parseWeightLbs(text: string): number | null {
  const m = text.match(/([\d,]+(?:\.\d+)?)\s*(?:lbs?\.?|pounds?)\b/i);
  if (!m) return null;
  const val = parseFloat(m[1].replace(/,/g, ''));
  return Number.isFinite(val) ? val : null;
}

function inferMetadata(row: {
  slug: string;
  title: string;
  category: string;
  subcategory: string;
  content_html: string;
  is_custom: number;
}): { sourceBook: string; publisher: string; tags: string[] } {
  const tags = new Set<string>();
  if (row.category) tags.add(row.category.toLowerCase());
  if (row.subcategory) tags.add(row.subcategory.toLowerCase());

  let publisher = 'Paizo';
  if (row.is_custom) {
    publisher = 'Custom';
    tags.add('custom');
  } else if (
    THIRD_PARTY_RE.test(row.slug) ||
    THIRD_PARTY_RE.test(row.title)
  ) {
    publisher = '3PP';
    tags.add('3pp');
  } else {
    tags.add('paizo');
  }

  let sourceBook = '';
  const head = row.content_html.slice(0, 6000);
  const tail =
    row.content_html.length > 6000 ? row.content_html.slice(-3000) : '';
  const scanText = head + '\n' + tail;

  // 1. Check Paizo SKU
  const skuMatch = scanText.match(/\b(PZO\d{4})\b/);
  if (skuMatch && PAIZO_SKU_TO_BOOK[skuMatch[1]]) {
    sourceBook = PAIZO_SKU_TO_BOOK[skuMatch[1]];
  }

  // 2. Check known book names in Source line or footer
  if (!sourceBook) {
    for (const [re, bookName] of KNOWN_BOOKS) {
      if (re.test(scanText)) {
        sourceBook = bookName;
        break;
      }
    }
  }

  // 3. Fallback by slug structure
  if (!sourceBook) {
    const s = row.slug.toLowerCase();
    if (publisher === 'Custom') {
      sourceBook = 'Custom';
    } else if (publisher === '3PP') {
      if (/kobold-press|-kp\b/.test(s)) sourceBook = 'Kobold Press (3PP)';
      else if (/petersen-games/.test(s)) sourceBook = 'Petersen Games (3PP)';
      else if (/-tohc\b|tome-of-horrors/.test(s))
        sourceBook = 'Tome of Horrors Complete (3PP)';
      else if (/dreamscarred/.test(s)) sourceBook = 'Dreamscarred Press (3PP)';
      else if (/rogue-genius/.test(s)) sourceBook = 'Rogue Genius Games (3PP)';
      else if (/rite-publishing/.test(s)) sourceBook = 'Rite Publishing (3PP)';
      else sourceBook = 'Third-Party (3PP)';
    } else if (
      s.startsWith('classes/core-classes/') ||
      s.startsWith('races/core-races/') ||
      s.startsWith('skills/')
    ) {
      sourceBook = 'Core Rulebook';
    } else if (s.startsWith('classes/hybrid-classes/')) {
      sourceBook = 'Advanced Class Guide';
    } else if (s.startsWith('classes/occult-classes/')) {
      sourceBook = 'Occult Adventures';
    } else if (s.startsWith('classes/unchained-classes/')) {
      sourceBook = 'Pathfinder Unchained';
    } else if (s.startsWith('classes/base-classes/')) {
      sourceBook = "Advanced Player's Guide";
    } else if (s.startsWith('races/other-races/featured-races/')) {
      sourceBook = 'Advanced Race Guide';
    } else if (s.startsWith('equipment/')) {
      sourceBook = 'Core Rulebook';
    } else if (s.startsWith('magic-items/')) {
      sourceBook = 'Core Rulebook';
    } else if (s.startsWith('traits/')) {
      sourceBook = "Advanced Player's Guide";
    }
  }

  // Extra semantic tags
  const sl = row.slug.toLowerCase();
  if (sl.includes('/archetypes/')) tags.add('archetype');
  if (sl.includes('core-classes')) tags.add('core-class');
  if (sl.includes('base-classes')) tags.add('base-class');
  if (sl.includes('hybrid-classes')) tags.add('hybrid-class');
  if (sl.includes('occult-classes')) tags.add('occult-class');
  if (sl.includes('unchained-classes')) tags.add('unchained-class');
  if (sl.includes('prestige-classes')) tags.add('prestige-class');
  if (sl.includes('npc-classes')) tags.add('npc-class');
  if (sl.includes('combat-feats')) tags.add('combat');
  if (sl.includes('metamagic-feats')) tags.add('metamagic');
  if (sl.includes('item-creation-feats')) tags.add('item-creation');
  if (sl.includes('monster-feats')) tags.add('monster');
  if (sl.includes('general-feats')) tags.add('general');

  return {
    sourceBook,
    publisher,
    tags: Array.from(tags),
  };
}

function parseFeatStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  const sl = row.slug.toLowerCase();
  // Skip index/overview pages
  if (
    sl === 'feats' ||
    /^feats\/[^/]+$/.test(sl) ||
    /\/(critical-feats|style-feats|teamwork-feats|grit-feats)$/.test(sl)
  ) {
    return null;
  }
  const text = stripTags(row.content_html);
  const featTypes: string[] = [];
  const parenMatch = row.title.match(/\(([^)]+)\)\s*$/);
  if (parenMatch) {
    for (const p of parenMatch[1].split(',')) {
      const t = p.trim();
      if (t && t.toLowerCase() !== '3pp') featTypes.push(t);
    }
  }
  if (featTypes.length === 0) {
    if (sl.includes('combat-feats')) featTypes.push('Combat');
    else if (sl.includes('metamagic-feats')) featTypes.push('Metamagic');
    else if (sl.includes('item-creation-feats')) featTypes.push('Item Creation');
    else if (sl.includes('monster-feats')) featTypes.push('Monster');
    else featTypes.push('General');
  }

  const prereqMatch = text.match(
    /Prerequisites?:\s*([^.]+(?:\.[^.]{0,60})?)(?=\s*Benefit:|\s*Normal:|\s*Special:|$)/i
  );
  const prereqRaw = prereqMatch ? prereqMatch[1].trim().slice(0, 260) : '';
  const benefitMatch = text.match(
    /Benefit:\s*([\s\S]{1,400}?)(?=\s*Normal:|\s*Special:|\s*Section 15|$)/i
  );
  const benefit = benefitMatch ? benefitMatch[1].trim().slice(0, 320) : '';

  const minAbilities: Record<string, number> = {};
  for (const [abbr, key] of [
    ['Str', 'str'],
    ['Dex', 'dex'],
    ['Con', 'con'],
    ['Int', 'int'],
    ['Wis', 'wis'],
    ['Cha', 'cha'],
  ] as const) {
    const am = prereqRaw.match(new RegExp(`\\b${abbr}\\s+(\\d+)`, 'i'));
    if (am) minAbilities[key] = Number(am[1]);
  }
  const babMatch = prereqRaw.match(
    /(?:BAB|base attack bonus)\s*\+?(\d+)/i
  );
  const minBab = babMatch ? Number(babMatch[1]) : undefined;

  return {
    ...existing,
    kind: 'feat',
    featTypes,
    prerequisites: prereqRaw,
    ...(Object.keys(minAbilities).length > 0 ? { minAbilities } : {}),
    ...(minBab !== undefined ? { minBab } : {}),
    benefit,
  };
}

function parseTraitStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  const sl = row.slug.toLowerCase();
  if (sl === 'traits' || /^traits\/[^/]+$/.test(sl)) return null;
  const text = stripTags(row.content_html);
  let traitCategory = 'General';
  if (sl.includes('combat-traits')) traitCategory = 'Combat';
  else if (sl.includes('faith-traits')) traitCategory = 'Faith';
  else if (sl.includes('magic-traits')) traitCategory = 'Magic';
  else if (sl.includes('social-traits')) traitCategory = 'Social';
  else if (sl.includes('race-traits')) traitCategory = 'Race';
  else if (sl.includes('regional-traits')) traitCategory = 'Regional';
  else if (sl.includes('religion-traits')) traitCategory = 'Religion';
  else if (sl.includes('campaign-traits')) traitCategory = 'Campaign';
  else if (sl.includes('equipment-traits')) traitCategory = 'Equipment';
  else if (sl.includes('drawbacks')) traitCategory = 'Drawback';

  const benefitMatch = text.match(
    /(?:Benefit|Effect):\s*([\s\S]{1,360}?)(?=\s*Section 15|$)/i
  );
  const benefit = benefitMatch
    ? benefitMatch[1].trim().slice(0, 300)
    : text.slice(0, 260);

  return {
    ...existing,
    kind: 'trait',
    traitCategory,
    benefit,
  };
}

function parseSkillStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  const sl = row.slug.toLowerCase();
  if (sl === 'skills' || !sl.startsWith('skills/')) return null;
  const m = row.title.match(
    /^([^(]+?)(?:\s*\((Str|Dex|Con|Int|Wis|Cha)([^)]*)\))?$/i
  );
  if (!m) return null;
  const skillName = m[1].trim();
  const abilRaw = (m[2] || '').toLowerCase();
  const flags = (m[3] || '').toLowerCase();
  if (!abilRaw) return null;
  return {
    ...existing,
    kind: 'skill',
    skillName,
    ability: abilRaw,
    trainedOnly: flags.includes('trained'),
    armorCheckPenalty: flags.includes('armor check'),
  };
}

function parseClassStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  const sl = row.slug.toLowerCase();
  const parts = sl.split('/');
  if (parts.length < 3) return null;

  const tierRaw = parts[1] || '';
  const classNameSlug = parts[2] || '';

  // Archetypes
  if (sl.includes('/archetypes/')) {
    if (sl.endsWith('/archetypes') || parts.length <= 4) return null;
    return {
      ...existing,
      kind: 'archetype',
      parentClass: classNameSlug,
    };
  }

  // Class sub-options (bloodlines, domains, mysteries, talents, orders, etc.)
  if (parts.length > 3) {
    const optionType = parts[3];
    if (parts.length === 4) return null; // index page
    return {
      ...existing,
      kind: 'class-option',
      parentClass: classNameSlug,
      optionType,
    };
  }

  // Top-level Class page (e.g. classes/core-classes/barbarian)
  const text = stripTags(row.content_html);
  const hdMatch = text.match(/Hit Die:\s*(d(?:4|6|8|10|12))/i);
  const skillRanksMatch = text.match(
    /Skill Ranks (?:Per|per) Level:\s*(\d+)\s*\+\s*Int/i
  );
  const alignMatch = text.match(/Alignment:\s*([^.]{2,60})\./i);

  let classTier = 'other';
  if (tierRaw === 'core-classes') classTier = 'core';
  else if (tierRaw === 'base-classes') classTier = 'base';
  else if (tierRaw === 'hybrid-classes') classTier = 'hybrid';
  else if (tierRaw === 'occult-classes') classTier = 'occult';
  else if (tierRaw === 'unchained-classes') classTier = 'unchained';
  else if (tierRaw === 'prestige-classes') classTier = 'prestige';
  else if (tierRaw === 'npc-classes') classTier = 'npc';

  const hd = hdMatch ? hdMatch[1].toLowerCase() : 'd8';
  // Infer BAB progression from table or HD heuristic
  let babProgression: 'full' | 'threeQuarters' | 'half' = 'threeQuarters';
  if (/\+20\/\+15\/\+10\/\+5/.test(text) || /\+10\/\+5/.test(text)) {
    babProgression = 'full';
  } else if (/\+15\/\+10\/\+5/.test(text)) {
    babProgression = 'threeQuarters';
  } else if (/\+10\/\+5/.test(text) === false && /\+6\/\+1/.test(text) && hd === 'd6') {
    babProgression = 'half';
  } else if (hd === 'd10' || hd === 'd12') {
    babProgression = 'full';
  } else if (hd === 'd6') {
    babProgression = 'half';
  }

  const skillRanksPerLevel = skillRanksMatch
    ? Number(skillRanksMatch[1])
    : 2;

  // Parse class skills sentence
  const classSkills: string[] = [];
  const csMatch = text.match(
    /(?:class skills are|The [^.]*? class skills are)\s+([^.]+)\./i
  );
  if (csMatch) {
    for (const seg of csMatch[1].split(',')) {
      const cleaned = seg
        .replace(/^and\s+/i, '')
        .replace(/\([^)]*\)/g, '')
        .trim();
      if (cleaned && cleaned.length < 40) classSkills.push(cleaned);
    }
  }

  return {
    ...existing,
    kind: 'class',
    classTier,
    hitDie: hd,
    babProgression,
    skillRanksPerLevel,
    ...(alignMatch ? { alignment: alignMatch[1].trim() } : {}),
    ...(classSkills.length > 0 ? { classSkills } : {}),
  };
}

function parseMagicItemStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  const sl = row.slug.toLowerCase();
  const parts = sl.split('/');
  if (parts.length < 3) return null;
  const text = stripTags(row.content_html.slice(0, 4000));

  let itemType = 'wondrous';
  if (sl.includes('/rings/')) itemType = 'ring';
  else if (sl.includes('/rods/')) itemType = 'rod';
  else if (sl.includes('/staves/')) itemType = 'staff';
  else if (sl.includes('/magic-weapons/')) itemType = 'weapon';
  else if (sl.includes('/magic-armor/')) itemType = 'armor';
  else if (sl.includes('/potions/')) itemType = 'potion';
  else if (sl.includes('/scrolls/')) itemType = 'scroll';
  else if (sl.includes('/wands/')) itemType = 'wand';
  else if (sl.includes('/artifacts/')) itemType = 'artifact';
  else if (sl.includes('/cursed-items/')) itemType = 'cursed';

  const priceMatch = text.match(/Price\s+([\d,]+\s*(?:pp|gp|sp|cp))/i);
  const priceGp = priceMatch ? parsePriceGp(priceMatch[1]) : null;
  const slotMatch = text.match(/Slot\s+([a-zA-Z\s-]+?)(?:;|CL|Weight|Price|$)/i);
  const clMatch = text.match(/\bCL\s+(\d+)/i);
  const weightMatch = text.match(/Weight\s+([\d.]+\s*lbs?\.?)/i);
  const weightLbs = weightMatch ? parseWeightLbs(weightMatch[1]) : null;
  const auraMatch = text.match(/Aura\s+([^;]{2,60})/i);

  if (priceGp === null && !slotMatch && !clMatch && !auraMatch) {
    return null; // likely an index page
  }

  return {
    ...existing,
    kind: 'magic-item',
    itemType,
    ...(slotMatch ? { slot: slotMatch[1].trim() } : {}),
    ...(priceGp !== null ? { priceGp } : {}),
    ...(weightLbs !== null ? { weightLbs } : {}),
    ...(clMatch ? { casterLevel: Number(clMatch[1]) } : {}),
    ...(auraMatch ? { aura: auraMatch[1].trim() } : {}),
  };
}

function parseEquipmentStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  const sl = row.slug.toLowerCase();
  const parts = sl.split('/');
  if (parts.length < 3) return null;
  const text = stripTags(row.content_html.slice(0, 3000));

  let gearType = 'adventuring-gear';
  if (sl.includes('/weapons/')) gearType = 'weapon';
  else if (sl.includes('/armor/'))
    gearType = row.title.toLowerCase().includes('shield') ? 'shield' : 'armor';
  else if (sl.includes('herbs-oils')) gearType = 'alchemical';
  else if (sl.includes('tools-kits')) gearType = 'tool';
  else if (sl.includes('containers-bags')) gearType = 'container';

  const priceMatch = text.match(/(?:Cost|Price)\s+([\d,.]+\s*(?:pp|gp|sp|cp))/i);
  const priceGp = priceMatch ? parsePriceGp(priceMatch[1]) : null;
  const weightMatch = text.match(/Weight\s+([\d,.]+\s*lbs?\.?)/i);
  const weightLbs = weightMatch ? parseWeightLbs(weightMatch[1]) : null;

  return {
    ...existing,
    kind: 'equipment',
    gearType,
    ...(priceGp !== null ? { priceGp } : {}),
    ...(weightLbs !== null ? { weightLbs } : {}),
  };
}

function parseRaceFallbackStructured(
  row: { slug: string; title: string; content_html: string },
  existing: Record<string, unknown>
): Record<string, unknown> | null {
  if (existing.kind === 'race') return null; // already enriched
  const sl = row.slug.toLowerCase();
  if (
    sl === 'races' ||
    sl.endsWith('/core-races') ||
    sl.endsWith('/other-races') ||
    sl.endsWith('/featured-races') ||
    sl.endsWith('/uncommon-races') ||
    sl.endsWith('/more-races') ||
    /standard-races|advanced-races|monstrous-races/.test(sl)
  ) {
    return null;
  }
  const text = stripTags(row.content_html.slice(0, 5000));
  if (!/(?:Racial Traits|Ability Score|Base Speed|Size)/i.test(text)) {
    return null;
  }

  const abilityMods: Record<string, number> = {};
  for (const [full, key] of [
    ['Strength', 'str'],
    ['Dexterity', 'dex'],
    ['Constitution', 'con'],
    ['Intelligence', 'int'],
    ['Wisdom', 'wis'],
    ['Charisma', 'cha'],
  ] as const) {
    const m = text.match(new RegExp(`([+-]\\d+)\\s+${full}`, 'i'));
    if (m) abilityMods[key] = Number(m[1]);
  }
  const anyPlus = /\+2\s+(?:to\s+)?(?:one|any)\s+ability/i.test(text)
    ? 2
    : undefined;
  const sizeMatch = text.match(
    /\b(Fine|Diminutive|Tiny|Small|Medium|Large|Huge)\s+(?:creatures?|size)/i
  );
  const speedMatch = text.match(/base speed of\s+(\d+)\s*feet/i);
  const senses: string[] = [];
  if (/low-light vision/i.test(text)) senses.push('Low-Light Vision');
  const dvMatch = text.match(/darkvision\s+(?:out\s+to\s+)?(\d+)\s*(?:ft|feet)/i);
  if (dvMatch) senses.push(`Darkvision ${dvMatch[1]} ft.`);

  return {
    ...existing,
    kind: 'race',
    abilityMods,
    ...(anyPlus !== undefined ? { anyAbilityBonus: anyPlus } : {}),
    size: sizeMatch ? sizeMatch[1] : 'Medium',
    baseSpeedFt: speedMatch ? Number(speedMatch[1]) : 30,
    ...(senses.length > 0 ? { senses } : {}),
  };
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function extractAggregateEquipmentItems(db: DatabaseSync): number {
  const aggregateSlugs: Array<{ slug: string; gearType: string }> = [
    {
      slug: 'equipment/goods-and-services/hunting-camping-survival-gear',
      gearType: 'adventuring-gear',
    },
    {
      slug: 'equipment/goods-and-services/containers-bags-boxes-more',
      gearType: 'container',
    },
    {
      slug: 'equipment/goods-and-services/tools-kits',
      gearType: 'tool',
    },
    {
      slug: 'equipment/goods-and-services/herbs-oils-other-substances',
      gearType: 'alchemical',
    },
    {
      slug: 'equipment/goods-and-services/animals-animal-gear',
      gearType: 'mount',
    },
  ];

  const existingTitles = new Set<string>(
    (
      db
        .prepare("SELECT title FROM pf1e_rules WHERE category = 'equipment'")
        .all() as Array<{ title: string }>
    ).map((r) => r.title.toLowerCase().trim())
  );

  const upsert = db.prepare(`
    INSERT INTO pf1e_rules
      (slug, title, category, subcategory, summary, content_html, structured_json, source_path, is_custom, source_book, publisher, tags_json, created_at, updated_at)
    VALUES (?, ?, 'equipment', 'catalog', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      summary = excluded.summary,
      content_html = excluded.content_html,
      structured_json = excluded.structured_json,
      source_book = excluded.source_book,
      publisher = excluded.publisher,
      tags_json = excluded.tags_json,
      updated_at = excluded.updated_at
  `);

  const now = new Date().toISOString();
  let inserted = 0;
  const seenSlugs = new Set<string>();

  for (const agg of aggregateSlugs) {
    const row = db
      .prepare('SELECT content_html FROM pf1e_rules WHERE slug = ?')
      .get(agg.slug) as { content_html: string } | undefined;
    if (!row) continue;

    // Parse <tr> rows with 3 or 4 <td> cells: Item | Price | Weight | [Source]
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trM: RegExpExecArray | null;
    while ((trM = trRe.exec(row.content_html)) !== null) {
      const cells: string[] = [];
      const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
      let tdM: RegExpExecArray | null;
      while ((tdM = tdRe.exec(trM[1])) !== null) {
        cells.push(tdM[1]);
      }
      if (cells.length < 3 || cells.length > 5) continue;

      const rawName = stripTags(cells[0])
        .replace(/\*+$/g, '')
        .trim();
      const rawPrice = stripTags(cells[1]);
      const rawWeight = stripTags(cells[2]);
      const rawSource = cells[3] ? stripTags(cells[3]) : '';

      if (!rawName || rawName.length < 2 || rawName.length > 70) continue;
      if (/^(item|name|weapon|armor|price|cost)$/i.test(rawName)) continue;

      const priceGp = parsePriceGp(rawPrice);
      const weightLbs = parseWeightLbs(rawWeight);
      if (priceGp === null && !/^-|free|varies/i.test(rawPrice)) continue;

      const itemSlug = `equipment/catalog/${slugify(rawName)}`;
      if (seenSlugs.has(itemSlug)) continue;
      if (existingTitles.has(rawName.toLowerCase())) continue;
      seenSlugs.add(itemSlug);
      existingTitles.add(rawName.toLowerCase());

      let sourceBook = 'Core Rulebook';
      const skuM = rawSource.match(/\b(PZO\d{4})\b/);
      if (skuM && PAIZO_SKU_TO_BOOK[skuM[1]]) {
        sourceBook = PAIZO_SKU_TO_BOOK[skuM[1]];
      } else if (rawSource) {
        for (const [re, bn] of KNOWN_BOOKS) {
          if (re.test(rawSource)) {
            sourceBook = bn;
            break;
          }
        }
      }

      const structured = {
        kind: 'equipment',
        gearType: agg.gearType,
        ...(priceGp !== null ? { priceGp } : {}),
        ...(weightLbs !== null ? { weightLbs } : {}),
        priceText: rawPrice,
        weightText: rawWeight,
      };
      const summary = `${rawName} — Price: ${rawPrice || '—'}, Weight: ${rawWeight || '—'}`;
      const html = `<p><strong>${rawName}</strong></p><p><strong>Price</strong> ${rawPrice || '—'}; <strong>Weight</strong> ${rawWeight || '—'}${sourceBook ? `; <strong>Source</strong> ${sourceBook}` : ''}</p>`;

      upsert.run(
        itemSlug,
        rawName,
        summary,
        html,
        JSON.stringify(structured),
        `/${itemSlug}/`,
        sourceBook,
        'Paizo',
        JSON.stringify(['equipment', 'catalog', agg.gearType, 'paizo']),
        now,
        now
      );
      inserted++;
    }
  }

  return inserted;
}

function importHeroLabUserFiles(db: DatabaseSync): number {
  if (!fs.existsSync(HL_DATA_DIR)) return 0;
  const userFiles = fs
    .readdirSync(HL_DATA_DIR)
    .filter((f) => f.toLowerCase().endsWith('.user'));

  const upsert = db.prepare(`
    INSERT INTO pf1e_rules
      (slug, title, category, subcategory, summary, content_html, structured_json, source_path, is_custom, source_book, publisher, tags_json, created_at, updated_at)
    VALUES (?, ?, ?, 'custom', ?, ?, ?, ?, 1, 'Custom (Hero Lab)', 'Custom', ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      title = excluded.title,
      summary = excluded.summary,
      content_html = excluded.content_html,
      structured_json = excluded.structured_json,
      updated_at = excluded.updated_at
  `);

  const now = new Date().toISOString();
  let count = 0;

  for (const uf of userFiles) {
    const xml = fs.readFileSync(path.join(HL_DATA_DIR, uf), 'utf8');
    const thingRe = /<thing\b([^>]*)>([\s\S]*?)<\/thing>/gi;
    let m: RegExpExecArray | null;
    while ((m = thingRe.exec(xml)) !== null) {
      const attrs = m[1];
      const inner = m[2];
      const idM = attrs.match(/\bid="([^"]*)"/i);
      const nameM = attrs.match(/\bname="([^"]*)"/i);
      const descM = attrs.match(/\bdescription="([^"]*)"/i);
      const compM = attrs.match(/\bcompset="([^"]*)"/i);
      if (!nameM) continue;

      const name = decodeHtml(nameM[1]).trim();
      const hlId = idM ? idM[1] : slugify(name);
      const compset = compM ? compM[1] : 'Wondrous';
      const rawDesc = descM ? decodeHtml(descM[1]) : '';
      const htmlDesc = rawDesc
        .replace(/\\n/g, '<br/>')
        .replace(/\{b\}([\s\S]*?)\{\/b\}/gi, '<strong>$1</strong>')
        .replace(/\{i\}([\s\S]*?)\{\/i\}/gi, '<em>$1</em>');

      const costM = inner.match(/field="gCost"\s+value="([^"]+)"/i);
      const weightM = inner.match(/field="gWeight"\s+value="([^"]+)"/i);
      const clM = inner.match(/field="iCL"\s+value="([^"]+)"/i);

      const priceGp = costM ? Number(costM[1]) : null;
      const weightLbs = weightM ? Number(weightM[1]) : null;
      const casterLevel = clM ? Number(clM[1]) : null;

      const isMagic = /wondrous|ring|rod|staff|magic|potion|wand|scroll/i.test(
        compset
      );
      const category = isMagic ? 'magic-items' : 'equipment';
      const slug = `${category}/custom/${slugify(name)}`;

      const structured = {
        kind: isMagic ? 'magic-item' : 'equipment',
        itemType: compset.toLowerCase(),
        heroLabId: hlId,
        ...(priceGp !== null && Number.isFinite(priceGp) ? { priceGp } : {}),
        ...(weightLbs !== null && Number.isFinite(weightLbs)
          ? { weightLbs }
          : {}),
        ...(casterLevel !== null && Number.isFinite(casterLevel)
          ? { casterLevel }
          : {}),
      };

      const html = `<p><strong>${name}</strong> <em>(Hero Lab Custom: ${uf})</em></p><p>${priceGp !== null ? `<strong>Price</strong> ${priceGp.toLocaleString()} gp; ` : ''}${weightLbs !== null ? `<strong>Weight</strong> ${weightLbs} lbs.; ` : ''}${casterLevel !== null ? `<strong>CL</strong> ${casterLevel}` : ''}</p><p>${htmlDesc}</p>`;

      upsert.run(
        slug,
        name,
        category,
        `${name} (Custom Hero Lab item from ${uf})`,
        html,
        JSON.stringify(structured),
        `/${slug}/`,
        JSON.stringify([category, 'custom', 'herolab']),
        now,
        now
      );
      count++;
    }
  }
  return count;
}

function main(): void {
  const db = new DatabaseSync(PF1E_DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');

  // Ensure metadata columns exist
  const cols = db
    .prepare('PRAGMA table_info(pf1e_rules)')
    .all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('source_book')) {
    db.exec("ALTER TABLE pf1e_rules ADD COLUMN source_book TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('publisher')) {
    db.exec("ALTER TABLE pf1e_rules ADD COLUMN publisher TEXT NOT NULL DEFAULT 'Paizo';");
  }
  if (!colNames.has('tags_json')) {
    db.exec("ALTER TABLE pf1e_rules ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_pf1e_cat_pub ON pf1e_rules(category, publisher);
    CREATE INDEX IF NOT EXISTS idx_pf1e_source_book ON pf1e_rules(source_book);
  `);

  console.log('Step 1: Enriching existing Codex rows with source_book, publisher, tags, and structured_json...');
  const rows = db
    .prepare(
      'SELECT id, slug, title, category, subcategory, content_html, structured_json, is_custom FROM pf1e_rules'
    )
    .all() as Array<{
    id: number;
    slug: string;
    title: string;
    category: string;
    subcategory: string;
    content_html: string;
    structured_json: string;
    is_custom: number;
  }>;

  const updateStmt = db.prepare(
    'UPDATE pf1e_rules SET source_book = ?, publisher = ?, tags_json = ?, structured_json = ? WHERE id = ?'
  );

  let structuredAdded = 0;
  const kindCounts = new Map<string, number>();

  db.exec('BEGIN');
  try {
    for (const row of rows) {
      const meta = inferMetadata(row);
      let existing: Record<string, unknown> = {};
      try {
        existing = JSON.parse(row.structured_json || '{}') as Record<
          string,
          unknown
        >;
      } catch {
        existing = {};
      }

      let nextStructured: Record<string, unknown> | null = null;
      if (!existing.kind) {
        if (row.category === 'feats') {
          nextStructured = parseFeatStructured(row, existing);
        } else if (row.category === 'traits') {
          nextStructured = parseTraitStructured(row, existing);
        } else if (row.category === 'skills') {
          nextStructured = parseSkillStructured(row, existing);
        } else if (row.category === 'classes') {
          nextStructured = parseClassStructured(row, existing);
        } else if (row.category === 'magic-items') {
          nextStructured = parseMagicItemStructured(row, existing);
        } else if (row.category === 'equipment') {
          nextStructured = parseEquipmentStructured(row, existing);
        } else if (row.category === 'races') {
          nextStructured = parseRaceFallbackStructured(row, existing);
        }
      }

      const finalStructured = nextStructured ?? existing;
      if (nextStructured) {
        structuredAdded++;
      }
      const kindKey = String(finalStructured.kind || 'none');
      kindCounts.set(kindKey, (kindCounts.get(kindKey) ?? 0) + 1);

      updateStmt.run(
        meta.sourceBook,
        meta.publisher,
        JSON.stringify(meta.tags),
        JSON.stringify(finalStructured),
        row.id
      );
    }

    console.log('Step 2: Extracting individual mundane gear items from aggregate equipment tables...');
    const gearInserted = extractAggregateEquipmentItems(db);

    console.log('Step 3: Importing custom Hero Lab .user items...');
    const userImported = importHeroLabUserFiles(db);

    db.exec('COMMIT');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');

    console.log('=== ENRICHMENT COMPLETE ===');
    console.log(`Existing rows processed: ${rows.length}`);
    console.log(`Newly structured entries: ${structuredAdded}`);
    console.log(`Mundane gear catalog items extracted: ${gearInserted}`);
    console.log(`Custom Hero Lab .user items imported: ${userImported}`);
    console.log('Structured kind distribution:');
    for (const [k, v] of Array.from(kindCounts.entries()).sort(
      (a, b) => b[1] - a[1]
    )) {
      console.log(`  ${k}: ${v}`);
    }
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

main();
