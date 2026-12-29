import type {
  AbilityKey,
  Pf1eAttackEntry,
  Pf1eCharacter,
  Pf1eRuleToggles,
  Pf1eSize,
  Pf1eTypedMod,
} from '../types';

export const DEFAULT_PF1E_RULE_TOGGLES: Pf1eRuleToggles = {
  classSkillBonus: true,
  armorCheckPenalty: true,
  maxDexCap: true,
  sizeModifiers: true,
  iterativeAttacks: true,
};

const SIZE_AC_ATK_MOD: Record<Pf1eSize, number> = {
  Fine: 8,
  Diminutive: 4,
  Tiny: 2,
  Small: 1,
  Medium: 0,
  Large: -1,
  Huge: -2,
  Gargantuan: -4,
  Colossal: -8,
};

export interface CalculatedAbility {
  total: number;
  mod: number;
}

export interface CalculatedSkill {
  name: string;
  ability: AbilityKey;
  ranks: number;
  classSkill: boolean;
  classBonus: number;
  acp: number;
  miscMod: number;
  total: number;
}

export interface CalculatedAttack {
  entry: Pf1eAttackEntry;
  primaryBonus: number;
  iteratives: number[];
  iterativeLabel: string;
  damageBonus: number;
  attackRollExpr: string;
  damageRollExpr: string;
}

export interface CalculatedCharacterStats {
  toggles: Pf1eRuleToggles;
  totalLevel: number;
  abilities: Record<AbilityKey, CalculatedAbility>;
  bab: number;
  iterativeBab: number[];
  saves: {
    fort: number;
    ref: number;
    will: number;
    baseFort: number;
    baseRef: number;
    baseWill: number;
  };
  ac: {
    total: number;
    touch: number;
    flatFooted: number;
    armor: number;
    shield: number;
    dex: number;
    size: number;
    natural: number;
    deflection: number;
    dodge: number;
    misc: number;
    maxDex: number | null;
    armorCheckPenalty: number;
  };
  cmb: number;
  cmd: number;
  initiative: number;
  concentration: number;
  spellDcByLevel: (spellLevel: number) => number;
  skills: CalculatedSkill[];
  attacks: CalculatedAttack[];
}

export function formatSigned(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`;
}

function formatRollExpr(dice: string, mod: number): string {
  const clean = dice.trim();
  if (mod === 0) return clean;
  return mod > 0 ? `${clean} + ${mod}` : `${clean} - ${Math.abs(mod)}`;
}

const STACKING_BONUS_TYPES = new Set([
  'untyped',
  'dodge',
  'circumstance',
  'racial',
]);

export function sumTypedMods(
  mods: Pf1eTypedMod[] | undefined,
  target: string
): number {
  if (!mods || mods.length === 0) return 0;
  let total = 0;
  const maxByType = new Map<string, number>();

  for (const m of mods) {
    if (!m.enabled || m.target !== target || !Number.isFinite(m.value)) continue;
    if (STACKING_BONUS_TYPES.has(m.type) || m.value < 0) {
      total += m.value;
    } else {
      const prev = maxByType.get(m.type) ?? 0;
      if (m.value > prev) maxByType.set(m.type, m.value);
    }
  }
  for (const v of maxByType.values()) total += v;
  return total;
}

const PF1E_CLASS_SKILLS: Record<string, string[]> = {
  barbarian: ['Acrobatics', 'Climb', 'Craft', 'Handle Animal', 'Intimidate', 'Knowledge (nature)', 'Perception', 'Ride', 'Survival', 'Swim'],
  bard: ['Acrobatics', 'Appraise', 'Bluff', 'Climb', 'Craft', 'Diplomacy', 'Disguise', 'Escape Artist', 'Intimidate', 'Knowledge (all)', 'Linguistics', 'Perception', 'Perform', 'Profession', 'Sense Motive', 'Sleight of Hand', 'Spellcraft', 'Stealth', 'Use Magic Device'],
  cleric: ['Appraise', 'Craft', 'Diplomacy', 'Heal', 'Knowledge (arcana)', 'Knowledge (history)', 'Knowledge (nobility)', 'Knowledge (planes)', 'Knowledge (religion)', 'Linguistics', 'Profession', 'Sense Motive', 'Spellcraft'],
  druid: ['Climb', 'Craft', 'Fly', 'Handle Animal', 'Heal', 'Knowledge (geography)', 'Knowledge (nature)', 'Perception', 'Profession', 'Ride', 'Spellcraft', 'Survival', 'Swim'],
  fighter: ['Climb', 'Craft', 'Handle Animal', 'Intimidate', 'Knowledge (dungeoneering)', 'Knowledge (engineering)', 'Profession', 'Ride', 'Survival', 'Swim'],
  monk: ['Acrobatics', 'Climb', 'Craft', 'Escape Artist', 'Intimidate', 'Knowledge (history)', 'Knowledge (religion)', 'Perception', 'Perform', 'Profession', 'Ride', 'Sense Motive', 'Stealth', 'Swim'],
  paladin: ['Craft', 'Diplomacy', 'Handle Animal', 'Heal', 'Knowledge (nobility)', 'Knowledge (religion)', 'Profession', 'Ride', 'Sense Motive', 'Spellcraft'],
  ranger: ['Climb', 'Craft', 'Handle Animal', 'Heal', 'Intimidate', 'Knowledge (dungeoneering)', 'Knowledge (geography)', 'Knowledge (nature)', 'Perception', 'Profession', 'Ride', 'Spellcraft', 'Stealth', 'Survival', 'Swim'],
  rogue: ['Acrobatics', 'Appraise', 'Bluff', 'Climb', 'Craft', 'Diplomacy', 'Disable Device', 'Disguise', 'Escape Artist', 'Intimidate', 'Knowledge (dungeoneering)', 'Knowledge (local)', 'Linguistics', 'Perception', 'Perform', 'Profession', 'Sense Motive', 'Sleight of Hand', 'Stealth', 'Swim', 'Use Magic Device'],
  sorcerer: ['Appraise', 'Bluff', 'Craft', 'Fly', 'Intimidate', 'Knowledge (arcana)', 'Profession', 'Spellcraft', 'Use Magic Device'],
  wizard: ['Appraise', 'Craft', 'Fly', 'Knowledge (all)', 'Linguistics', 'Profession', 'Spellcraft'],
  alchemist: ['Appraise', 'Craft', 'Disable Device', 'Fly', 'Heal', 'Knowledge (arcana)', 'Knowledge (nature)', 'Perception', 'Profession', 'Sleight of Hand', 'Spellcraft', 'Survival', 'Use Magic Device'],
  cavalier: ['Bluff', 'Climb', 'Craft', 'Diplomacy', 'Handle Animal', 'Intimidate', 'Profession', 'Ride', 'Sense Motive', 'Swim'],
  gunslinger: ['Acrobatics', 'Bluff', 'Climb', 'Craft', 'Handle Animal', 'Heal', 'Intimidate', 'Knowledge (engineering)', 'Knowledge (local)', 'Perception', 'Profession', 'Ride', 'Sleight of Hand', 'Survival', 'Swim'],
  inquisitor: ['Bluff', 'Climb', 'Craft', 'Diplomacy', 'Disguise', 'Heal', 'Intimidate', 'Knowledge (arcana)', 'Knowledge (dungeoneering)', 'Knowledge (nature)', 'Knowledge (planes)', 'Knowledge (religion)', 'Perception', 'Profession', 'Ride', 'Sense Motive', 'Spellcraft', 'Stealth', 'Survival', 'Swim'],
  magus: ['Climb', 'Craft', 'Fly', 'Intimidate', 'Knowledge (arcana)', 'Knowledge (dungeoneering)', 'Knowledge (planes)', 'Profession', 'Ride', 'Spellcraft', 'Swim', 'Use Magic Device'],
  oracle: ['Craft', 'Diplomacy', 'Heal', 'Knowledge (history)', 'Knowledge (planes)', 'Knowledge (religion)', 'Profession', 'Sense Motive', 'Spellcraft'],
  summoner: ['Craft', 'Fly', 'Handle Animal', 'Knowledge (all)', 'Linguistics', 'Profession', 'Ride', 'Spellcraft', 'Use Magic Device'],
  witch: ['Craft', 'Fly', 'Heal', 'Intimidate', 'Knowledge (arcana)', 'Knowledge (history)', 'Knowledge (nature)', 'Knowledge (planes)', 'Profession', 'Spellcraft', 'Use Magic Device'],
  antipaladin: ['Bluff', 'Craft', 'Disguise', 'Handle Animal', 'Intimidate', 'Knowledge (religion)', 'Profession', 'Ride', 'Sense Motive', 'Spellcraft', 'Stealth'],
  ninja: ['Acrobatics', 'Appraise', 'Bluff', 'Climb', 'Craft', 'Diplomacy', 'Disable Device', 'Disguise', 'Escape Artist', 'Intimidate', 'Knowledge (local)', 'Knowledge (nobility)', 'Linguistics', 'Perception', 'Perform', 'Profession', 'Sense Motive', 'Sleight of Hand', 'Stealth', 'Swim', 'Use Magic Device'],
  samurai: ['Bluff', 'Climb', 'Craft', 'Diplomacy', 'Handle Animal', 'Intimidate', 'Profession', 'Ride', 'Sense Motive', 'Swim'],
  arcanist: ['Appraise', 'Craft', 'Fly', 'Knowledge (all)', 'Linguistics', 'Profession', 'Spellcraft', 'Use Magic Device'],
  bloodrager: ['Acrobatics', 'Climb', 'Craft', 'Handle Animal', 'Intimidate', 'Knowledge (arcana)', 'Perception', 'Ride', 'Spellcraft', 'Survival', 'Swim'],
  brawler: ['Acrobatics', 'Climb', 'Craft', 'Escape Artist', 'Handle Animal', 'Intimidate', 'Knowledge (dungeoneering)', 'Knowledge (local)', 'Perception', 'Profession', 'Ride', 'Sense Motive', 'Swim'],
  hunter: ['Climb', 'Craft', 'Handle Animal', 'Heal', 'Intimidate', 'Knowledge (dungeoneering)', 'Knowledge (geography)', 'Knowledge (nature)', 'Perception', 'Profession', 'Ride', 'Spellcraft', 'Stealth', 'Survival', 'Swim'],
  investigator: ['Acrobatics', 'Appraise', 'Bluff', 'Climb', 'Craft', 'Diplomacy', 'Disable Device', 'Disguise', 'Escape Artist', 'Heal', 'Intimidate', 'Knowledge (all)', 'Linguistics', 'Perception', 'Perform', 'Profession', 'Sense Motive', 'Sleight of Hand', 'Spellcraft', 'Stealth', 'Use Magic Device'],
  shaman: ['Craft', 'Diplomacy', 'Fly', 'Handle Animal', 'Heal', 'Knowledge (nature)', 'Knowledge (planes)', 'Knowledge (religion)', 'Profession', 'Ride', 'Spellcraft', 'Survival'],
  skald: ['Acrobatics', 'Appraise', 'Bluff', 'Climb', 'Craft', 'Diplomacy', 'Escape Artist', 'Handle Animal', 'Intimidate', 'Knowledge (all)', 'Linguistics', 'Perception', 'Perform', 'Profession', 'Ride', 'Sense Motive', 'Spellcraft', 'Swim', 'Use Magic Device'],
  slayer: ['Acrobatics', 'Bluff', 'Climb', 'Craft', 'Disguise', 'Heal', 'Intimidate', 'Knowledge (dungeoneering)', 'Knowledge (geography)', 'Knowledge (local)', 'Perception', 'Profession', 'Ride', 'Sense Motive', 'Stealth', 'Survival', 'Swim'],
  swashbuckler: ['Acrobatics', 'Bluff', 'Climb', 'Craft', 'Diplomacy', 'Escape Artist', 'Intimidate', 'Knowledge (local)', 'Knowledge (nobility)', 'Perception', 'Perform', 'Profession', 'Ride', 'Sense Motive', 'Sleight of Hand', 'Swim'],
  warpriest: ['Climb', 'Craft', 'Diplomacy', 'Handle Animal', 'Heal', 'Intimidate', 'Knowledge (engineering)', 'Knowledge (religion)', 'Profession', 'Ride', 'Sense Motive', 'Spellcraft', 'Survival', 'Swim'],
  warrior: ['Climb', 'Craft', 'Handle Animal', 'Intimidate', 'Profession', 'Ride', 'Swim'],
  expert: [],
  adept: ['Craft', 'Handle Animal', 'Heal', 'Knowledge (all)', 'Profession', 'Spellcraft', 'Survival'],
  aristocrat: ['Appraise', 'Bluff', 'Craft', 'Diplomacy', 'Disguise', 'Handle Animal', 'Intimidate', 'Knowledge (all)', 'Linguistics', 'Perception', 'Perform', 'Profession', 'Ride', 'Sense Motive', 'Swim', 'Survival'],
  commoner: ['Climb', 'Craft', 'Handle Animal', 'Perception', 'Profession', 'Ride', 'Swim'],
};

export function syncClassSkills(char: Pf1eCharacter): boolean {
  const matched = new Set<string>();
  let allKnowledge = false;

  for (const cls of char.classes) {
    const rawName = cls.name.toLowerCase();
    for (const [key, list] of Object.entries(PF1E_CLASS_SKILLS)) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(rawName)) {
        for (const sk of list) {
          if (sk === 'Knowledge (all)') allKnowledge = true;
          else matched.add(sk.toLowerCase());
        }
      }
    }
  }

  if (matched.size === 0 && !allKnowledge) return false;

  let changed = false;
  for (const sk of char.skills) {
    const lower = sk.name.toLowerCase();
    const isMatch =
      matched.has(lower) ||
      (allKnowledge && lower.startsWith('knowledge')) ||
      Array.from(matched).some(
        (m) =>
          (m === 'craft' || m === 'perform' || m === 'profession') &&
          lower.startsWith(m)
      );
    if (sk.classSkill !== isMatch) {
      sk.classSkill = isMatch;
      changed = true;
    }
  }
  return changed;
}

export function calculateCharacterStats(
  char: Pf1eCharacter,
  overrideToggles?: Partial<Pf1eRuleToggles>
): CalculatedCharacterStats {
  const toggles: Pf1eRuleToggles = {
    ...DEFAULT_PF1E_RULE_TOGGLES,
    ...(char.ruleToggles ?? {}),
    ...(overrideToggles ?? {}),
  };

  // 1. Abilities
  const tMods = char.typedMods ?? [];
  const keys: AbilityKey[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
  const abilities = {} as Record<AbilityKey, CalculatedAbility>;
  for (const k of keys) {
    const total =
      (char.abilities.base[k] ?? 10) +
      (char.abilities.racial[k] ?? 0) +
      (char.abilities.enhancement[k] ?? 0) +
      (char.abilities.temp[k] ?? 0) +
      (char.abilities.misc[k] ?? 0) +
      sumTypedMods(tMods, k);
    abilities[k] = {
      total,
      mod: Math.floor((total - 10) / 2),
    };
  }

  // 2. Classes -> Total Level, BAB, Base Saves
  let totalLevel = 0;
  let bab = 0;
  let baseFort = 0;
  let baseRef = 0;
  let baseWill = 0;

  for (const cls of char.classes) {
    const lvl = Math.max(0, cls.level);
    totalLevel += lvl;
    if (cls.babProgression === 'full') {
      bab += lvl;
    } else if (cls.babProgression === '3/4') {
      bab += Math.floor(lvl * 0.75);
    } else {
      bab += Math.floor(lvl * 0.5);
    }
    baseFort += cls.fortGood
      ? 2 + Math.floor(lvl / 2)
      : Math.floor(lvl / 3);
    baseRef += cls.refGood ? 2 + Math.floor(lvl / 2) : Math.floor(lvl / 3);
    baseWill += cls.willGood
      ? 2 + Math.floor(lvl / 2)
      : Math.floor(lvl / 3);
  }

  const ov = char.gmOverrides;
  if (typeof ov?.bab === 'number' && Number.isFinite(ov.bab)) {
    bab = ov.bab;
  }

  const iterativeBab: number[] = [bab];
  if (toggles.iterativeAttacks) {
    for (let b = bab - 5; b >= 1; b -= 5) {
      iterativeBab.push(b);
    }
  }

  // 3. Saving Throws
  const fort =
    baseFort +
    abilities.con.mod +
    (char.saveMisc.fort ?? 0) +
    sumTypedMods(tMods, 'fort');
  const ref =
    baseRef +
    abilities.dex.mod +
    (char.saveMisc.ref ?? 0) +
    sumTypedMods(tMods, 'ref');
  const will =
    baseWill +
    abilities.wis.mod +
    (char.saveMisc.will ?? 0) +
    sumTypedMods(tMods, 'will');

  // 4. Size & AC
  const sizeMod = toggles.sizeModifiers
    ? SIZE_AC_ATK_MOD[char.size] ?? 0
    : 0;
  const specialSizeMod = -sizeMod;

  let armor = sumTypedMods(tMods, 'armor');
  let shield = sumTypedMods(tMods, 'shield');
  let natural = sumTypedMods(tMods, 'natural');
  let deflection = sumTypedMods(tMods, 'deflection');
  let dodge = sumTypedMods(tMods, 'dodge');
  let acMisc = sumTypedMods(tMods, 'ac');
  let maxDex: number | null = null;
  let armorCheckPenalty = 0;

  for (const item of char.acItems) {
    if (!item.equipped) continue;
    // PF1e: armor, shield, natural, and deflection bonuses do not stack (highest applies); dodge & untyped stack
    if (item.kind === 'armor') armor = Math.max(armor, item.acBonus);
    else if (item.kind === 'shield') shield = Math.max(shield, item.acBonus);
    else if (item.kind === 'natural') natural = Math.max(natural, item.acBonus);
    else if (item.kind === 'deflection') deflection = Math.max(deflection, item.acBonus);
    else if (item.kind === 'dodge') dodge += item.acBonus;
    else acMisc += item.acBonus;

    if (toggles.maxDexCap && item.maxDex !== null && item.maxDex >= 0) {
      maxDex = maxDex === null ? item.maxDex : Math.min(maxDex, item.maxDex);
    }
    if (item.armorCheckPenalty !== 0) {
      armorCheckPenalty += -Math.abs(item.armorCheckPenalty);
    }
  }

  const effectiveDexToAc =
    maxDex !== null ? Math.min(abilities.dex.mod, maxDex) : abilities.dex.mod;

  const acTotal =
    10 +
    armor +
    shield +
    effectiveDexToAc +
    sizeMod +
    natural +
    deflection +
    dodge +
    acMisc;
  const acTouch =
    10 +
    effectiveDexToAc +
    sizeMod +
    deflection +
    dodge +
    acMisc +
    sumTypedMods(tMods, 'touch');
  const acFlatFooted =
    10 +
    armor +
    shield +
    Math.min(0, effectiveDexToAc) +
    sizeMod +
    natural +
    deflection +
    acMisc +
    sumTypedMods(tMods, 'flatFooted');

  // 5. CMB / CMD & Initiative
  const cmb = bab + abilities.str.mod + specialSizeMod + sumTypedMods(tMods, 'cmb');
  const cmd =
    10 +
    bab +
    abilities.str.mod +
    abilities.dex.mod +
    specialSizeMod +
    deflection +
    dodge +
    acMisc +
    sumTypedMods(tMods, 'cmd');
  const initiative =
    abilities.dex.mod + (char.initMisc ?? 0) + sumTypedMods(tMods, 'init');

  // 6. Spells
  const castMod = char.castingAbility
    ? abilities[char.castingAbility].mod
    : 0;
  const concentration = (char.casterLevel ?? 0) + castMod;
  const spellDcByLevel = (spellLevel: number) =>
    10 + Math.max(0, spellLevel) + castMod;

  // 7. Skills
  const skills: CalculatedSkill[] = char.skills.map((s) => {
    const abilMod = abilities[s.ability]?.mod ?? 0;
    const classBonus =
      toggles.classSkillBonus && s.classSkill && s.ranks > 0 ? 3 : 0;
    const acp =
      toggles.armorCheckPenalty && s.armorCheckPenaltyApplies
        ? armorCheckPenalty
        : 0;
    const total =
      s.ranks +
      abilMod +
      classBonus +
      acp +
      (s.miscMod ?? 0) +
      sumTypedMods(tMods, 'skills') +
      sumTypedMods(tMods, `skill:${s.name}`);
    return {
      name: s.name,
      ability: s.ability,
      ranks: s.ranks,
      classSkill: s.classSkill,
      classBonus,
      acp,
      miscMod: s.miscMod ?? 0,
      total,
    };
  });

  // 8. Attacks
  const globalAtkMod = sumTypedMods(tMods, 'attack');
  const globalDmgMod = sumTypedMods(tMods, 'damage');

  const attacks: CalculatedAttack[] = char.attacks.map((atk) => {
    const atkMod = abilities[atk.attackAbility]?.mod ?? 0;
    let modAtkSum = 0;
    let modDmgFlat = 0;
    const modDmgDice: string[] = [];

    for (const m of atk.mods ?? []) {
      if (!m.enabled) continue;
      if (m.attackMod) modAtkSum += m.attackMod;
      const d = (m.damageMod ?? '').trim();
      if (d) {
        if (/^[+-]?\d+$/.test(d)) {
          modDmgFlat += Number(d);
        } else {
          modDmgDice.push(d.replace(/^\+/, ''));
        }
      }
    }

    const primaryBonus =
      atk.bonusOverride !== undefined && atk.bonusOverride !== null
        ? atk.bonusOverride + modAtkSum + globalAtkMod
        : bab + atkMod + sizeMod + (atk.enhancement ?? 0) + modAtkSum + globalAtkMod;

    const iteratives = [primaryBonus];
    if (toggles.iterativeAttacks) {
      for (let i = 1; i < iterativeBab.length; i++) {
        iteratives.push(primaryBonus - i * 5);
      }
    }

    const rawDmgAbilMod = atk.damageAbility
      ? abilities[atk.damageAbility]?.mod ?? 0
      : 0;
    const dmgAbilMod =
      atk.twoHanded && rawDmgAbilMod > 0
        ? Math.floor(rawDmgAbilMod * 1.5)
        : rawDmgAbilMod;
    const damageBonus =
      dmgAbilMod + (atk.enhancement ?? 0) + modDmgFlat + globalDmgMod;

    const baseDice = (atk.damageDice || '1d4').trim();
    const allDice =
      modDmgDice.length > 0 ? `${baseDice} + ${modDmgDice.join(' + ')}` : baseDice;

    return {
      entry: atk,
      primaryBonus,
      iteratives,
      iterativeLabel: iteratives.map(formatSigned).join('/'),
      damageBonus,
      attackRollExpr: formatRollExpr('1d20', primaryBonus),
      damageRollExpr: formatRollExpr(allDice, damageBonus),
    };
  });

  const finalBab = bab;
  const finalIterativeBab = iterativeBab;
  const finalFort =
    typeof ov?.fort === 'number' && Number.isFinite(ov.fort) ? ov.fort : fort;
  const finalRef =
    typeof ov?.ref === 'number' && Number.isFinite(ov.ref) ? ov.ref : ref;
  const finalWill =
    typeof ov?.will === 'number' && Number.isFinite(ov.will) ? ov.will : will;
  const finalAcTotal =
    typeof ov?.ac === 'number' && Number.isFinite(ov.ac) ? ov.ac : acTotal;
  const finalAcTouch =
    typeof ov?.touchAc === 'number' && Number.isFinite(ov.touchAc)
      ? ov.touchAc
      : acTouch;
  const finalAcFlat =
    typeof ov?.flatFootedAc === 'number' && Number.isFinite(ov.flatFootedAc)
      ? ov.flatFootedAc
      : acFlatFooted;
  const finalCmb =
    typeof ov?.cmb === 'number' && Number.isFinite(ov.cmb) ? ov.cmb : cmb;
  const finalCmd =
    typeof ov?.cmd === 'number' && Number.isFinite(ov.cmd) ? ov.cmd : cmd;
  const finalInit =
    typeof ov?.initiative === 'number' && Number.isFinite(ov.initiative)
      ? ov.initiative
      : initiative;

  return {
    toggles,
    totalLevel,
    abilities,
    bab: finalBab,
    iterativeBab: finalIterativeBab,
    saves: {
      fort: finalFort,
      ref: finalRef,
      will: finalWill,
      baseFort,
      baseRef,
      baseWill,
    },
    ac: {
      total: finalAcTotal,
      touch: finalAcTouch,
      flatFooted: finalAcFlat,
      armor,
      shield,
      dex: effectiveDexToAc,
      size: sizeMod,
      natural,
      deflection,
      dodge,
      misc: acMisc,
      maxDex,
      armorCheckPenalty,
    },
    cmb: finalCmb,
    cmd: finalCmd,
    initiative: finalInit,
    concentration,
    spellDcByLevel,
    skills,
    attacks,
  };
}

/** Sort PF1e spells by level (0 through 9), then alphabetically A–Z within each level. */
export function sortSpells<T extends { level: number; name: string }>(
  spells: readonly T[]
): T[] {
  return [...spells].sort((a, b) => {
    const la = Number.isFinite(a.level) ? Math.max(0, Math.min(9, Math.floor(a.level))) : 99;
    const lb = Number.isFinite(b.level) ? Math.max(0, Math.min(9, Math.floor(b.level))) : 99;
    if (la !== lb) return la - lb;
    return (a.name || '').localeCompare(b.name || '', undefined, {
      sensitivity: 'base',
    });
  });
}

/** Generate ranked Codex lookup queries from a character sheet entry label. */
export function buildCodexSearchQueries(
  rawName: string,
  fallbackExtra?: string
): string[] {
  const queries: string[] = [];
  const push = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2 && !queries.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      queries.push(clean);
    }
  };

  const base = (rawName || '').trim();
  if (!base) {
    if (fallbackExtra) push(fallbackExtra);
    return queries;
  }

  const strippedTags = base
    .replace(
      /\s*\([^)]*(?:\/day|\/week|\/round|\bEx\b|\bSp\b|\bSu\b|@\s*[\d.]+\s*lbs?|CL\s*\d+|\d+\/\d+)[^)]*\)/gi,
      ''
    )
    .replace(/\s*[-+]\d+\/\+\d+$/g, '')
    .trim();
  push(strippedTags);

  const domainMatch = base.match(/Cleric\s+Domain\s*\(([^)]+)\)/i);
  if (domainMatch?.[1]) {
    push(`${domainMatch[1].trim()} Domain`);
    push(domainMatch[1].trim());
  }
  const bloodlineMatch = base.match(/Bloodline(?:\s+Arcana)?:\s*([^(\n]+)/i);
  if (bloodlineMatch?.[1]) {
    push(`${bloodlineMatch[1].trim()} Bloodline`);
    push(bloodlineMatch[1].trim());
  }

  const noParens = strippedTags.replace(/\s*\([^)]*\)/g, '').trim();
  push(noParens);

  const noEnh = noParens
    .replace(
      /^(?:masterwork|mwk|cold iron|alchemical silver|mithral|adamantine|darkwood)\s+/i,
      ''
    )
    .replace(/^\+\d+\s+/, '')
    .replace(/\s*\+\d+$/, '')
    .replace(/,\s*(?:masterwork|mwk|silver|platinum|cold iron|darkwood).*$/i, '')
    .trim();
  push(noEnh);

  const magicConsumable = noEnh.match(/^(?:potion|wand|scroll|oil)\s+of\s+(.+)$/i);
  if (magicConsumable?.[1]) {
    const inner = magicConsumable[1].trim();
    const inv = inner.match(/^([^,]+),\s*(lesser|greater|mass|communal|improved)$/i);
    if (inv) {
      push(`${inv[2]} ${inv[1]}`);
    }
    push(inner);
  }

  if (noParens.includes(',')) {
    const [head, tail] = noParens.split(',', 2).map((s) => s.trim());
    if (/^(lesser|greater|mass|improved|composite)$/i.test(tail)) {
      push(`${tail} ${head}`);
    }
    push(head);
  }

  push(base);
  if (fallbackExtra) push(fallbackExtra);
  return queries;
}
