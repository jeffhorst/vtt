type CharacterCategory = 'pc' | 'npc' | 'mob';
type AbilityKey = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
type Pf1eSize =
  | 'Fine'
  | 'Diminutive'
  | 'Tiny'
  | 'Small'
  | 'Medium'
  | 'Large'
  | 'Huge'
  | 'Gargantuan'
  | 'Colossal';

interface Pf1eSkillEntry {
  name: string;
  ability: AbilityKey;
  ranks: number;
  classSkill: boolean;
  miscMod: number;
}

interface Pf1eAttackEntry {
  id: string;
  name: string;
  kind: 'melee' | 'ranged';
  attackAbility: AbilityKey;
  damageAbility: AbilityKey | null;
  damageDice: string;
  critRange: number;
  critMult: number;
  damageType: string;
  enhancement: number;
  bonusOverride?: number | null;
}

interface Pf1eArmorEntry {
  id: string;
  name: string;
  kind: 'armor' | 'shield' | 'natural' | 'deflection' | 'dodge' | 'misc';
  acBonus: number;
  maxDex: number | null;
  armorCheckPenalty: number;
  arcaneSpellFailure: number;
  equipped: boolean;
}

interface Pf1eFeatureEntry {
  id: string;
  name: string;
  kind: 'feat' | 'trait' | 'special' | 'gear';
  ruleId?: number | null;
  summary?: string;
  quantity?: number;
}

function decodeEntities(str: string): string {
  return str
    .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) =>
      String.fromCharCode(parseInt(h, 16))
    )
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&times;/g, '×');
}

function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .trim();
}

function parseSignedInt(str: string | undefined, fallback = 0): number {
  if (!str) return fallback;
  const cleaned = str.replace(/[–−]/g, '-').trim();
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) ? n : fallback;
}

function emptyAbilityRecord(val = 0): Record<AbilityKey, number> {
  return { str: val, dex: val, con: val, int: val, wis: val, cha: val };
}

const SKILL_ABILITY_MAP: Record<string, AbilityKey> = {
  acrobatics: 'dex',
  appraise: 'int',
  bluff: 'cha',
  climb: 'str',
  craft: 'int',
  diplomacy: 'cha',
  'disable device': 'dex',
  disguise: 'cha',
  'escape artist': 'dex',
  fly: 'dex',
  'handle animal': 'cha',
  heal: 'wis',
  intimidate: 'cha',
  'knowledge (arcana)': 'int',
  'knowledge (dungeoneering)': 'int',
  'knowledge (engineering)': 'int',
  'knowledge (geography)': 'int',
  'knowledge (history)': 'int',
  'knowledge (local)': 'int',
  'knowledge (nature)': 'int',
  'knowledge (nobility)': 'int',
  'knowledge (planes)': 'int',
  'knowledge (religion)': 'int',
  linguistics: 'int',
  perception: 'wis',
  perform: 'cha',
  profession: 'wis',
  ride: 'dex',
  'sense motive': 'wis',
  'sleight of hand': 'dex',
  spellcraft: 'int',
  stealth: 'dex',
  survival: 'wis',
  swim: 'str',
  'use magic device': 'cha',
};

function guessSkillAbility(name: string): AbilityKey {
  const lower = name.toLowerCase().trim();
  if (SKILL_ABILITY_MAP[lower]) return SKILL_ABILITY_MAP[lower];
  if (lower.startsWith('knowledge')) return 'int';
  if (lower.startsWith('craft')) return 'int';
  if (lower.startsWith('perform')) return 'cha';
  if (lower.startsWith('profession')) return 'wis';
  return 'int';
}

function parseAttacks(
  line: string,
  kind: 'melee' | 'ranged'
): Pf1eAttackEntry[] {
  const results: Pf1eAttackEntry[] = [];
  const parts = line.split(/\s+or\s+|,\s+(?=[a-zA-Z])/);
  let idx = 0;
  for (const part of parts) {
    const m = part
      .trim()
      .match(/^(.+?)\s+([+\-–−]\d+(?:\/[+\-–−]\d+)*)\s*\(([^)]+)\)/);
    if (!m) continue;
    const atkName = m[1].trim();
    const atkBonus = parseSignedInt(m[2].split('/')[0]);
    const dmgSpec = m[3].trim();
    const diceMatch = dmgSpec.match(/(\d+d\d+(?:[+\-–−]\d+)?)/i);
    const critRangeMatch = dmgSpec.match(/\/(\d+)[–-]20/);
    const critMultMatch = dmgSpec.match(/\/[×x](\d+)/i);

    const rawDice = diceMatch ? diceMatch[1].replace(/[–−]/g, '-') : '1d4';
    // Statblock damage like "1d8+4" already includes the creature's STR modifier;
    // leave damageAbility null when a flat bonus is baked in so calc.ts does not double-add STR.
    const hasFlatBonus = /[+-]\d+$/.test(rawDice);

    results.push({
      id: `${kind}-${++idx}-${Date.now()}`,
      name: atkName,
      kind,
      attackAbility: kind === 'melee' ? 'str' : 'dex',
      damageAbility: kind === 'melee' && !hasFlatBonus ? 'str' : null,
      damageDice: rawDice,
      critRange: critRangeMatch ? parseInt(critRangeMatch[1], 10) : 20,
      critMult: critMultMatch ? parseInt(critMultMatch[1], 10) : 2,
      damageType: 'slashing',
      enhancement: 0,
      bonusOverride: atkBonus,
    });
  }
  return results;
}

export function parseBestiaryToCharacter(params: {
  title: string;
  contentHtml: string;
  ruleId: number;
  category: CharacterCategory;
  ownerId: number | null;
}) {
  const sbMatch = params.contentHtml.match(
    /<div[^>]*class="[^"]*statblock[^"]*"[^>]*>([\s\S]*?)<\/div>/i
  );
  const blockText = stripTags(sbMatch ? sbMatch[1] : params.contentHtml);

  const crMatch = blockText.match(/\bCR\s+([0-9/]+)/i);
  const sizeMatch = blockText.match(
    /\b(?:LG|NG|CG|LN|N|CN|LE|NE|CE)\s+(Fine|Diminutive|Tiny|Small|Medium|Large|Huge|Gargantuan|Colossal)\b/i
  );
  const alignMatch = blockText.match(
    /\b(LG|NG|CG|LN|N|CN|LE|NE|CE)\s+(?:Fine|Diminutive|Tiny|Small|Medium|Large|Huge|Gargantuan|Colossal)\b/i
  );

  const size = (sizeMatch ? sizeMatch[1] : 'Medium') as Pf1eSize;
  const alignment = alignMatch ? alignMatch[1] : 'N';

  const base = emptyAbilityRecord(10);
  const abilKeys: Array<[RegExp, AbilityKey]> = [
    [/\bStr\s+(\d+|—|-)/i, 'str'],
    [/\bDex\s+(\d+|—|-)/i, 'dex'],
    [/\bCon\s+(\d+|—|-)/i, 'con'],
    [/\bInt\s+(\d+|—|-)/i, 'int'],
    [/\bWis\s+(\d+|—|-)/i, 'wis'],
    [/\bCha\s+(\d+|—|-)/i, 'cha'],
  ];
  for (const [rx, key] of abilKeys) {
    const m = blockText.match(rx);
    if (m && /^\d+$/.test(m[1])) {
      base[key] = parseInt(m[1], 10);
    }
  }

  const dexMod = Math.floor((base.dex - 10) / 2);
  const initMatch = blockText.match(/\bInit\s+([+\-–−]\d+)/i);
  const initMisc = initMatch ? parseSignedInt(initMatch[1]) - dexMod : 0;

  const hpMatch = blockText.match(/\bhp\s+(\d+)/i);
  const maxHp = hpMatch ? parseInt(hpMatch[1], 10) : 10;

  const speedMatch = blockText.match(/\bSpeed\s+(\d+)\s*ft/i);
  const speedFt = speedMatch ? parseInt(speedMatch[1], 10) : 30;

  const sensesMatch = blockText.match(/Senses\s+([^\n;]+)/i);
  const senses = sensesMatch
    ? sensesMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const babMatch = blockText.match(/\bBase Atk\s+([+\-–−]\d+)/i);
  const bab = babMatch ? Math.max(0, parseSignedInt(babMatch[1])) : 1;
  const syntheticBaseSave = Math.floor(Math.max(1, bab) / 3);

  const fortMatch = blockText.match(/\bFort\s+([+\-–−]\d+)/i);
  const refMatch = blockText.match(/\bRef\s+([+\-–−]\d+)/i);
  const willMatch = blockText.match(/\bWill\s+([+\-–−]\d+)/i);
  const saveMisc = {
    fort: fortMatch
      ? parseSignedInt(fortMatch[1]) - Math.floor((base.con - 10) / 2) - syntheticBaseSave
      : 0,
    ref: refMatch ? parseSignedInt(refMatch[1]) - dexMod - syntheticBaseSave : 0,
    will: willMatch
      ? parseSignedInt(willMatch[1]) - Math.floor((base.wis - 10) / 2) - syntheticBaseSave
      : 0,
  };

  const acLineMatch = blockText.match(/\bAC\s+\d+[^\n]*/i);
  const acBreakdown = acLineMatch ? acLineMatch[0] : '';
  const acItems: Pf1eArmorEntry[] = [];
  const acArmorMatch = acBreakdown.match(/([+\-–−]\d+)\s+armor\b/i);
  if (acArmorMatch) {
    acItems.push({
      id: `armor-${Date.now()}`,
      name: 'Armor',
      kind: 'armor',
      acBonus: parseSignedInt(acArmorMatch[1]),
      maxDex: null,
      armorCheckPenalty: 0,
      arcaneSpellFailure: 0,
      equipped: true,
    });
  }
  const acShieldMatch = acBreakdown.match(/([+\-–−]\d+)\s+shield\b/i);
  if (acShieldMatch) {
    acItems.push({
      id: `shield-${Date.now()}`,
      name: 'Shield',
      kind: 'shield',
      acBonus: parseSignedInt(acShieldMatch[1]),
      maxDex: null,
      armorCheckPenalty: 0,
      arcaneSpellFailure: 0,
      equipped: true,
    });
  }
  const acNatMatch = acBreakdown.match(/([+\-–−]\d+)\s+natural\b/i);
  if (acNatMatch) {
    acItems.push({
      id: `nat-${Date.now()}`,
      name: 'Natural Armor',
      kind: 'natural',
      acBonus: parseSignedInt(acNatMatch[1]),
      maxDex: null,
      armorCheckPenalty: 0,
      arcaneSpellFailure: 0,
      equipped: true,
    });
  }
  const acDeflectMatch = acBreakdown.match(/([+\-–−]\d+)\s+deflection\b/i);
  if (acDeflectMatch) {
    acItems.push({
      id: `deflect-${Date.now()}`,
      name: 'Deflection',
      kind: 'deflection',
      acBonus: parseSignedInt(acDeflectMatch[1]),
      maxDex: null,
      armorCheckPenalty: 0,
      arcaneSpellFailure: 0,
      equipped: true,
    });
  }
  const acDodgeMatch = acBreakdown.match(/([+\-–−]\d+)\s+dodge\b/i);
  if (acDodgeMatch) {
    acItems.push({
      id: `dodge-${Date.now()}`,
      name: 'Dodge',
      kind: 'dodge',
      acBonus: parseSignedInt(acDodgeMatch[1]),
      maxDex: null,
      armorCheckPenalty: 0,
      arcaneSpellFailure: 0,
      equipped: true,
    });
  }

  const attacks: Pf1eAttackEntry[] = [];
  const meleeLine = blockText.match(/\bMelee\s+([^\n]+)/i);
  if (meleeLine) attacks.push(...parseAttacks(meleeLine[1], 'melee'));
  const rangedLine = blockText.match(/\bRanged\s+([^\n]+)/i);
  if (rangedLine) attacks.push(...parseAttacks(rangedLine[1], 'ranged'));

  const feats: Pf1eFeatureEntry[] = [];
  const featsLine = blockText.match(/\bFeats\s+([^\n]+)/i);
  if (featsLine) {
    featsLine[1].split(',').forEach((f, idx) => {
      const name = f.trim();
      if (name) feats.push({ id: `feat-${idx}-${Date.now()}`, name, kind: 'feat' });
    });
  }

  const skills: Pf1eSkillEntry[] = [];
  const skillsLine = blockText.match(/\bSkills\s+([^\n;]+)/i);
  if (skillsLine) {
    skillsLine[1].split(',').forEach((s) => {
      const m = s.trim().match(/^(.+?)\s+([+\-–−]\d+)$/);
      if (!m) return;
      const name = m[1].trim();
      const total = parseSignedInt(m[2]);
      const abil = guessSkillAbility(name);
      const abilMod = Math.floor((base[abil] - 10) / 2);
      skills.push({
        name,
        ability: abil,
        ranks: Math.max(0, total - abilMod),
        classSkill: false,
        miscMod: 0,
      });
    });
  }

  const langMatch = blockText.match(/\bLanguages\s+([^\n]+)/i);
  const languages = langMatch ? langMatch[1].trim() : '';

  const tokenSize =
    size === 'Large'
      ? 48
      : size === 'Huge'
      ? 64
      : size === 'Small'
      ? 20
      : size === 'Tiny'
      ? 14
      : 26;

  return {
    ownerId: params.ownerId,
    category: params.category,
    name: params.title,
    race: params.title,
    alignment,
    size,
    cr: crMatch ? crMatch[1] : undefined,
    classes: [
      {
        name: 'Monster / HD',
        level: Math.max(1, bab),
        hd: 8,
        babProgression: 'full',
        fortGood: false,
        refGood: false,
        willGood: false,
      },
    ],
    tokenColor: params.category === 'npc' ? '#4a90e2' : '#e05a47',
    tokenSize,
    sourceRuleId: params.ruleId,
    abilities: {
      base,
      racial: emptyAbilityRecord(0),
      enhancement: emptyAbilityRecord(0),
      temp: emptyAbilityRecord(0),
      misc: emptyAbilityRecord(0),
    },
    hp: {
      max: maxHp,
      current: maxHp,
      nonlethal: 0,
      temp: 0,
    },
    speedFt,
    initMisc,
    saveMisc,
    castingAbility: null,
    casterLevel: 0,
    senses,
    languages,
    skills,
    attacks,
    acItems,
    feats,
    traits: [],
    specialAbilities: [],
    spells: [],
    gear: [],
    notes: '',
  };
}
