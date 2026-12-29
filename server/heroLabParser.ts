import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { validateImageMagicBytes } from './security.js';

const AVATARS_DIR = path.resolve(process.cwd(), 'data', 'avatars');
const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_BYTES = 10 * 1024 * 1024; // 10 MB per entry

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

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function readZipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return [];

  const totalEntries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < totalEntries && i < MAX_ZIP_ENTRIES && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      localHeaderOffset,
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntryBuffer(buf: Buffer, entry: ZipEntry): Buffer | null {
  const lh = entry.localHeaderOffset;
  if (lh < 0 || lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  if (
    entry.compressedSize < 0 ||
    dataStart < 0 ||
    dataStart + entry.compressedSize > buf.length
  ) {
    return null;
  }
  const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.compressionMethod === 0) {
    if (slice.length > MAX_ZIP_ENTRY_BYTES) return null;
    return Buffer.from(slice);
  }
  if (entry.compressionMethod === 8) {
    try {
      return zlib.inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
    } catch {
      return null;
    }
  }
  return null;
}

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) =>
      String.fromCharCode(parseInt(h, 16))
    );
}

function getAttr(attrs: string, name: string): string {
  const re = new RegExp(`\\b${name}="([^"]*)"`, 'i');
  const m = attrs.match(re);
  return m ? decodeXml(m[1]).trim() : '';
}

function getSignedInt(raw: string, fallback = 0): number {
  const m = raw.match(/([+-]?\d+)/);
  return m ? parseInt(m[1], 10) : fallback;
}

function extractSection(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : '';
}

function extractTagOpenAttrs(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}\\b([^>]*)/?>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : '';
}

function extractAllBlocks(
  xml: string,
  tag: string
): Array<{ attrs: string; inner: string }> {
  const out: Array<{ attrs: string; inner: string }> = [];
  const re = new RegExp(
    `<${tag}\\b([^>]*)(?:/>|>([\\s\\S]*?)</${tag}>)`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ attrs: m[1] || '', inner: m[2] || '' });
  }
  return out;
}

const CLASS_PROFILES: Record<
  string,
  {
    hd: number;
    bab: 'full' | '3/4' | '1/2';
    fort: boolean;
    ref: boolean;
    will: boolean;
    castAbil?: AbilityKey;
  }
> = {
  barbarian: { hd: 12, bab: 'full', fort: true, ref: false, will: false },
  bard: { hd: 8, bab: '3/4', fort: false, ref: true, will: true, castAbil: 'cha' },
  cleric: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'wis' },
  druid: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'wis' },
  fighter: { hd: 10, bab: 'full', fort: true, ref: false, will: false },
  monk: { hd: 8, bab: '3/4', fort: true, ref: true, will: true },
  paladin: { hd: 10, bab: 'full', fort: true, ref: false, will: true, castAbil: 'cha' },
  ranger: { hd: 10, bab: 'full', fort: true, ref: true, will: false, castAbil: 'wis' },
  rogue: { hd: 8, bab: '3/4', fort: false, ref: true, will: false },
  sorcerer: { hd: 6, bab: '1/2', fort: false, ref: false, will: true, castAbil: 'cha' },
  wizard: { hd: 6, bab: '1/2', fort: false, ref: false, will: true, castAbil: 'int' },
  alchemist: { hd: 8, bab: '3/4', fort: true, ref: true, will: false, castAbil: 'int' },
  cavalier: { hd: 10, bab: 'full', fort: true, ref: false, will: false },
  inquisitor: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'wis' },
  magus: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'int' },
  oracle: { hd: 8, bab: '3/4', fort: false, ref: false, will: true, castAbil: 'cha' },
  summoner: { hd: 8, bab: '3/4', fort: false, ref: false, will: true, castAbil: 'cha' },
  witch: { hd: 6, bab: '1/2', fort: false, ref: false, will: true, castAbil: 'int' },
  gunslinger: { hd: 10, bab: 'full', fort: true, ref: true, will: false },
  bloodrager: { hd: 10, bab: 'full', fort: true, ref: false, will: false, castAbil: 'cha' },
  brawler: { hd: 10, bab: 'full', fort: true, ref: true, will: false },
  hunter: { hd: 8, bab: '3/4', fort: true, ref: true, will: false, castAbil: 'wis' },
  investigator: { hd: 8, bab: '3/4', fort: false, ref: true, will: true, castAbil: 'int' },
  shaman: { hd: 8, bab: '3/4', fort: false, ref: false, will: true, castAbil: 'wis' },
  skald: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'cha' },
  slayer: { hd: 10, bab: 'full', fort: true, ref: true, will: false },
  swashbuckler: { hd: 10, bab: 'full', fort: false, ref: true, will: false },
  warpriest: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'wis' },
  arcanist: { hd: 6, bab: '1/2', fort: false, ref: false, will: true, castAbil: 'int' },
  kineticist: { hd: 8, bab: '3/4', fort: true, ref: true, will: false },
  psychic: { hd: 6, bab: '1/2', fort: false, ref: false, will: true, castAbil: 'int' },
  mesmerist: { hd: 8, bab: '3/4', fort: false, ref: true, will: true, castAbil: 'cha' },
  occultist: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'int' },
  spiritualist: { hd: 8, bab: '3/4', fort: true, ref: false, will: true, castAbil: 'wis' },
};

function normalizeSize(raw: string): Pf1eSize {
  const valid: Pf1eSize[] = [
    'Fine',
    'Diminutive',
    'Tiny',
    'Small',
    'Medium',
    'Large',
    'Huge',
    'Gargantuan',
    'Colossal',
  ];
  const hit = valid.find((s) => s.toLowerCase() === raw.trim().toLowerCase());
  return hit ?? 'Medium';
}

function titleCase(s: string): string {
  if (!s) return '';
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function parseAbilityKey(raw: string): AbilityKey {
  const k = raw.trim().toLowerCase().slice(0, 3);
  if (
    k === 'str' ||
    k === 'dex' ||
    k === 'con' ||
    k === 'int' ||
    k === 'wis' ||
    k === 'cha'
  ) {
    return k;
  }
  return 'str';
}

function savePortraitBuffer(buf: Buffer, ext: string): string {
  const check = validateImageMagicBytes(buf);
  if (!check.valid || !check.mime) {
    return '';
  }
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
  const mimeExt =
    check.mime === 'image/png'
      ? 'png'
      : check.mime === 'image/webp'
      ? 'webp'
      : check.mime === 'image/gif'
      ? 'gif'
      : 'jpg';
  const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || mimeExt;
  const finalExt =
    cleanExt === 'png' || cleanExt === 'jpg' || cleanExt === 'jpeg' || cleanExt === 'webp' || cleanExt === 'gif'
      ? cleanExt
      : mimeExt;
  const filename = `hl-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${finalExt}`;
  fs.writeFileSync(path.join(AVATARS_DIR, filename), buf);
  return `/api/avatars/${filename}`;
}

export interface ParsedHeroLabCharacter {
  data: Record<string, unknown>;
  isMinion: boolean;
  masterName?: string;
}

function parseSingleHeroXml(
  charXml: string,
  charAttrs: string,
  options: {
    ownerId: number | null;
    category: 'pc' | 'npc' | 'mob';
    avatarUrl: string | null;
    isMinion: boolean;
    masterName?: string;
  }
): ParsedHeroLabCharacter {
  const name = getAttr(charAttrs, 'name') || 'Imported Hero';
  const player = getAttr(charAttrs, 'playername');

  // Race, Alignment, Size, Deity
  const raceAttrs = extractTagOpenAttrs(charXml, 'race');
  const race = titleCase(
    getAttr(raceAttrs, 'displayname') || getAttr(raceAttrs, 'name') || 'Human'
  );
  const alignAttrs = extractTagOpenAttrs(charXml, 'alignment');
  const alignment = getAttr(alignAttrs, 'name') || 'Neutral';
  const sizeAttrs = extractTagOpenAttrs(charXml, 'size');
  const size = normalizeSize(getAttr(sizeAttrs, 'name') || 'Medium');
  const deityAttrs = extractTagOpenAttrs(charXml, 'deity');
  const deity = getAttr(deityAttrs, 'name') || '';

  // Classes
  const classesSection = extractSection(charXml, 'classes');
  const classBlocks = extractAllBlocks(classesSection, 'class');
  let castingAbility: AbilityKey | null = null;
  let casterLevel = 0;

  const classes = classBlocks.map((cb) => {
    const cname = getAttr(cb.attrs, 'name') || 'Fighter';
    const level = Math.max(1, getSignedInt(getAttr(cb.attrs, 'level'), 1));
    const cl = getSignedInt(getAttr(cb.attrs, 'casterlevel'), 0);
    const prof = CLASS_PROFILES[cname.toLowerCase()] ?? {
      hd: 8,
      bab: '3/4' as const,
      fort: false,
      ref: false,
      will: false,
    };
    if (cl > casterLevel) {
      casterLevel = cl;
      castingAbility = prof.castAbil ?? castingAbility ?? 'int';
    }
    return {
      name: cname,
      level,
      hd: prof.hd,
      babProgression: prof.bab,
      fortGood: prof.fort,
      refGood: prof.ref,
      willGood: prof.will,
    };
  });

  // Abilities
  const base: Record<AbilityKey, number> = {
    str: 10,
    dex: 10,
    con: 10,
    int: 10,
    wis: 10,
    cha: 10,
  };
  const racial: Record<AbilityKey, number> = {
    str: 0,
    dex: 0,
    con: 0,
    int: 0,
    wis: 0,
    cha: 0,
  };
  const enhancement: Record<AbilityKey, number> = {
    str: 0,
    dex: 0,
    con: 0,
    int: 0,
    wis: 0,
    cha: 0,
  };
  const temp: Record<AbilityKey, number> = {
    str: 0,
    dex: 0,
    con: 0,
    int: 0,
    wis: 0,
    cha: 0,
  };
  const misc: Record<AbilityKey, number> = {
    str: 0,
    dex: 0,
    con: 0,
    int: 0,
    wis: 0,
    cha: 0,
  };

  const attrSection = extractSection(charXml, 'attributes');
  for (const ab of extractAllBlocks(attrSection, 'attribute')) {
    const key = parseAbilityKey(getAttr(ab.attrs, 'name'));
    const valAttrs = extractTagOpenAttrs(ab.inner, 'attrvalue');
    const bVal = getSignedInt(getAttr(valAttrs, 'base'), 10);
    const mVal = getSignedInt(getAttr(valAttrs, 'modified'), bVal);
    base[key] = bVal;
    if (mVal !== bVal) {
      enhancement[key] = mVal - bVal;
    }
  }

  // Health
  const healthAttrs = extractTagOpenAttrs(charXml, 'health');
  const maxHp = Math.max(1, getSignedInt(getAttr(healthAttrs, 'hitpoints'), 10));
  const curHp = getSignedInt(getAttr(healthAttrs, 'currenthp'), maxHp);
  const nonlethal = getSignedInt(getAttr(healthAttrs, 'nonlethal'), 0);

  // Saves
  const savesSection = extractSection(charXml, 'saves');
  const saveMisc = { fort: 0, ref: 0, will: 0 };
  for (const sb of extractAllBlocks(savesSection, 'save')) {
    const abbr = getAttr(sb.attrs, 'abbr').toLowerCase();
    const fromResist = getSignedInt(getAttr(sb.attrs, 'fromresist'), 0);
    const fromMisc = getSignedInt(getAttr(sb.attrs, 'frommisc'), 0);
    const totalMisc = fromResist + fromMisc;
    if (abbr === 'fort') saveMisc.fort = totalMisc;
    else if (abbr === 'ref') saveMisc.ref = totalMisc;
    else if (abbr === 'will') saveMisc.will = totalMisc;
  }

  // Initiative & Movement
  const initAttrs = extractTagOpenAttrs(charXml, 'initiative');
  const initTotal = getSignedInt(getAttr(initAttrs, 'total'), 0);
  const initAttr = getSignedInt(getAttr(initAttrs, 'attrtext'), 0);
  const initMisc = initTotal - initAttr;

  const moveSection = extractSection(charXml, 'movement');
  const speedAttrs = extractTagOpenAttrs(moveSection, 'speed');
  const baseSpeedAttrs = extractTagOpenAttrs(moveSection, 'basespeed');
  const speedFt = getSignedInt(
    getAttr(baseSpeedAttrs, 'value') || getAttr(speedAttrs, 'value'),
    30
  );
  const armorFt = getSignedInt(getAttr(speedAttrs, 'value'), speedFt);

  // Senses & Languages
  const sensesSection = extractSection(charXml, 'senses');
  const senses = extractAllBlocks(sensesSection, 'special')
    .map((s) => getAttr(s.attrs, 'shortname') || getAttr(s.attrs, 'name'))
    .filter(Boolean);

  const langSection = extractSection(charXml, 'languages');
  const languages = extractAllBlocks(langSection, 'language')
    .map((l) => getAttr(l.attrs, 'name'))
    .filter(Boolean)
    .join(', ');

  // Defenses & AC Breakdown
  const acItems: Array<Record<string, unknown>> = [];
  const defSection = extractSection(charXml, 'defenses');
  let armorAcCovered = 0;
  let shieldAcCovered = 0;
  for (const arm of extractAllBlocks(defSection, 'armor')) {
    const aname = getAttr(arm.attrs, 'name') || 'Armor';
    const acVal = getSignedInt(getAttr(arm.attrs, 'ac'), 0);
    const equipped = getAttr(arm.attrs, 'equipped').toLowerCase() === 'yes';
    const isShield = /shield|buckler/i.test(aname);
    if (equipped) {
      if (isShield) shieldAcCovered += acVal;
      else armorAcCovered += acVal;
    }
    const wAttrs = extractTagOpenAttrs(arm.inner, 'weight');
    const weight = parseFloat(getAttr(wAttrs, 'value')) || 0;
    const rawMaxDex = getAttr(arm.attrs, 'maxdex');
    const parsedMaxDex =
      rawMaxDex !== '' && /^-?\d+$/.test(rawMaxDex.trim())
        ? parseInt(rawMaxDex.trim(), 10)
        : null;
    const rawAcp =
      getAttr(arm.attrs, 'acp') || getAttr(arm.attrs, 'armorcheckpenalty');
    const parsedAcp = rawAcp ? getSignedInt(rawAcp, 0) : 0;
    const rawAsf =
      getAttr(arm.attrs, 'asf') || getAttr(arm.attrs, 'arcanespellfailure');
    const parsedAsf = rawAsf ? Math.max(0, getSignedInt(rawAsf, 0)) : 0;
    acItems.push({
      id: `hl-ac-${acItems.length + 1}`,
      name: aname,
      kind: isShield ? 'shield' : 'armor',
      acBonus: acVal,
      maxDex: parsedMaxDex,
      armorCheckPenalty: parsedAcp,
      arcaneSpellFailure: parsedAsf,
      weight,
      equipped,
    });
  }

  const acAttrs = extractTagOpenAttrs(charXml, 'armorclass');
  const extraAcMap: Array<[string, string, string]> = [
    ['fromarmor', 'armor', 'Armor Bonus'],
    ['fromshield', 'shield', 'Shield Bonus'],
    ['fromnatural', 'natural', 'Natural Armor'],
    ['fromdeflect', 'deflection', 'Deflection'],
    ['fromdodge', 'dodge', 'Dodge'],
    ['frommisc', 'misc', 'Misc AC'],
  ];
  for (const [attr, kind, label] of extraAcMap) {
    let val = getSignedInt(getAttr(acAttrs, attr), 0);
    if (attr === 'fromarmor') val -= armorAcCovered;
    if (attr === 'fromshield') val -= shieldAcCovered;
    if (val !== 0) {
      // Fold remainder onto an already-equipped armor/shield item so non-stacking Math.max in calc.ts preserves it
      if (attr === 'fromarmor' || attr === 'fromshield') {
        const existingItem = acItems.find(
          (it) => it.kind === kind && Boolean(it.equipped)
        );
        if (existingItem) {
          existingItem.acBonus = Number(existingItem.acBonus ?? 0) + val;
          continue;
        }
      }
      acItems.push({
        id: `hl-ac-${acItems.length + 1}`,
        name: label,
        kind,
        acBonus: val,
        maxDex: null,
        armorCheckPenalty: 0,
        arcaneSpellFailure: 0,
        equipped: true,
      });
    }
  }

  // Attacks (Melee + Ranged)
  const attacks: Array<Record<string, unknown>> = [];
  const parseWeaponGroup = (sectionTag: string, kind: 'melee' | 'ranged') => {
    const sec = extractSection(charXml, sectionTag);
    for (const wb of extractAllBlocks(sec, 'weapon')) {
      const wname = getAttr(wb.attrs, 'name') || 'Attack';
      const dmgRaw = getAttr(wb.attrs, 'damage') || '1d4';
      const critRaw = getAttr(wb.attrs, 'crit') || '20/x2';
      const atkRaw = getAttr(wb.attrs, 'attack') || '+0';
      const typeRaw = getAttr(wb.attrs, 'typetext') || '';

      const firstAtk = getSignedInt(atkRaw.split('/')[0], 0);
      const diceM = dmgRaw.match(/(\d+d\d+)/i);
      const damageDice = diceM ? diceM[1] : '1d4';
      const enhM = wname.match(/^\+(\d+)\b/);
      const enhancementBonus = enhM ? parseInt(enhM[1], 10) : 0;

      let critRange = 20;
      let critMult = 2;
      const critM = critRaw.match(/(\d+)(?:-20)?\s*\/\s*[x×](\d+)/i);
      if (critM) {
        critRange = parseInt(critM[1], 10) || 20;
        critMult = parseInt(critM[2], 10) || 2;
      }

      const rangedAttrs = extractTagOpenAttrs(wb.inner, 'rangedattack');
      const range = getAttr(rangedAttrs, 'rangeinctext') || undefined;

      attacks.push({
        id: `hl-atk-${attacks.length + 1}`,
        name: wname,
        kind,
        attackAbility: kind === 'ranged' ? 'dex' : 'str',
        damageAbility: kind === 'ranged' && /crossbow/i.test(wname) ? null : 'str',
        damageDice,
        critRange,
        critMult,
        damageType: typeRaw,
        ...(range ? { range } : {}),
        enhancement: enhancementBonus,
        bonusOverride: firstAtk,
        notes: `Hero Lab: ${atkRaw}, ${dmgRaw} (${critRaw})`,
      });
    }
  };
  parseWeaponGroup('melee', 'melee');
  parseWeaponGroup('ranged', 'ranged');

  // Skills
  const skillsSection = extractSection(charXml, 'skills');
  const skills = extractAllBlocks(skillsSection, 'skill').map((sb) => {
    const sname = getAttr(sb.attrs, 'name') || 'Skill';
    const ranks = getSignedInt(getAttr(sb.attrs, 'ranks'), 0);
    const totalVal = getSignedInt(getAttr(sb.attrs, 'value'), 0);
    const attrBonus = getSignedInt(getAttr(sb.attrs, 'attrbonus'), 0);
    const abil = parseAbilityKey(getAttr(sb.attrs, 'attrname') || 'dex');
    const acp = getAttr(sb.attrs, 'armorcheck').toLowerCase() === 'yes';
    const classSkill = getAttr(sb.attrs, 'classskill').toLowerCase() === 'yes';
    const expectedBase = ranks + attrBonus + (classSkill && ranks > 0 ? 3 : 0);
    return {
      name: sname,
      ability: abil,
      ranks,
      classSkill,
      miscMod: totalVal - expectedBase,
      armorCheckPenaltyApplies: acp,
    };
  });

  // Feats
  const featsSection = extractSection(charXml, 'feats');
  const feats = extractAllBlocks(featsSection, 'feat').map((fb, idx) => ({
    id: `hl-feat-${idx + 1}`,
    name: getAttr(fb.attrs, 'name') || 'Feat',
    kind: 'feat' as const,
    summary: decodeXml(extractSection(fb.inner, 'description')).slice(0, 400),
  }));

  // Traits
  const traitsSection = extractSection(charXml, 'traits');
  const traits = extractAllBlocks(traitsSection, 'trait').map((tb, idx) => ({
    id: `hl-trait-${idx + 1}`,
    name: getAttr(tb.attrs, 'name') || 'Trait',
    kind: 'trait' as const,
    summary: decodeXml(extractSection(tb.inner, 'description')).slice(0, 400),
  }));
  const traitNamesLower = new Set(traits.map((t) => t.name.toLowerCase()));

  // Racial, Template, Faction & Special Abilities
  const racialAbilities: Array<Record<string, unknown>> = [];
  const templateAbilities: Array<Record<string, unknown>> = [];
  const factionAbilities: Array<Record<string, unknown>> = [];
  const specialAbilities: Array<Record<string, unknown>> = [];

  const raceLower = race.trim().toLowerCase();

  // Templates (<templates summary="..."> or <template name="...">)
  const templatesAttrs = extractTagOpenAttrs(charXml, 'templates');
  const templatesSec = extractSection(charXml, 'templates');
  const tplBlocks = extractAllBlocks(templatesSec, 'template');
  for (const tb of tplBlocks) {
    const tname = getAttr(tb.attrs, 'name') || getAttr(tb.attrs, 'shortname');
    if (!tname) continue;
    templateAbilities.push({
      id: `hl-tpl-${templateAbilities.length + 1}`,
      name: tname,
      kind: 'template',
      summary: decodeXml(extractSection(tb.inner, 'description')).slice(0, 400),
    });
  }
  const tplSummary = getAttr(templatesAttrs, 'summary').trim();
  if (tplSummary && templateAbilities.length === 0) {
    for (const part of tplSummary.split(',').map((s) => s.trim()).filter(Boolean)) {
      templateAbilities.push({
        id: `hl-tpl-${templateAbilities.length + 1}`,
        name: part,
        kind: 'template',
        summary: '',
      });
    }
  }

  // Factions (<factions><faction name="...">)
  const factionsSec = extractSection(charXml, 'factions');
  for (const fb of extractAllBlocks(factionsSec, 'faction')) {
    const fname = getAttr(fb.attrs, 'name') || getAttr(fb.attrs, 'shortname');
    if (!fname) continue;
    factionAbilities.push({
      id: `hl-fac-${factionAbilities.length + 1}`,
      name: fname,
      kind: 'faction',
      summary: decodeXml(extractSection(fb.inner, 'description')).slice(0, 400),
    });
  }

  // Racial Senses (e.g. Low-Light Vision, Darkvision)
  for (const sp of extractAllBlocks(sensesSection, 'special')) {
    const sname = getAttr(sp.attrs, 'name') || getAttr(sp.attrs, 'shortname');
    if (!sname) continue;
    if (racialAbilities.some((x) => x.name === sname)) continue;
    racialAbilities.push({
      id: `hl-rac-${racialAbilities.length + 1}`,
      name: sname,
      kind: 'racial',
      summary: decodeXml(extractSection(sp.inner, 'description')).slice(0, 400),
    });
  }

  for (const secTag of ['otherspecials', 'defensive', 'skillabilities']) {
    const sec = extractSection(charXml, secTag);
    for (const sp of extractAllBlocks(sec, 'special')) {
      const sname = getAttr(sp.attrs, 'name') || getAttr(sp.attrs, 'shortname');
      if (!sname) continue;
      if (traitNamesLower.has(sname.toLowerCase())) continue;
      const srcText = getAttr(sp.attrs, 'sourcetext').trim().toLowerCase();
      const desc = decodeXml(extractSection(sp.inner, 'description')).slice(0, 400);
      if (raceLower && (srcText === raceLower || srcText.includes(raceLower))) {
        if (!racialAbilities.some((x) => x.name === sname)) {
          racialAbilities.push({
            id: `hl-rac-${racialAbilities.length + 1}`,
            name: sname,
            kind: 'racial',
            summary: desc,
          });
        }
        continue;
      }
      if (srcText.includes('template')) {
        if (!templateAbilities.some((x) => x.name === sname)) {
          templateAbilities.push({
            id: `hl-tpl-${templateAbilities.length + 1}`,
            name: sname,
            kind: 'template',
            summary: desc,
          });
        }
        continue;
      }
      if (srcText.includes('faction')) {
        if (!factionAbilities.some((x) => x.name === sname)) {
          factionAbilities.push({
            id: `hl-fac-${factionAbilities.length + 1}`,
            name: sname,
            kind: 'faction',
            summary: desc,
          });
        }
        continue;
      }
      if (specialAbilities.some((x) => x.name === sname)) continue;
      specialAbilities.push({
        id: `hl-spec-${specialAbilities.length + 1}`,
        name: sname,
        kind: 'special',
        summary: desc,
      });
    }
  }

  // Spells (memorized + known + spellbook + spell-like)
  const spells: Array<Record<string, unknown>> = [];
  const seenSpells = new Set<string>();
  for (const secTag of [
    'spellsmemorized',
    'spellsknown',
    'spellbook',
    'spelllike',
  ]) {
    const sec = extractSection(charXml, secTag);
    for (const sp of extractAllBlocks(sec, 'spell')) {
      const sname = getAttr(sp.attrs, 'name');
      if (!sname) continue;
      const lvl = Math.max(0, getSignedInt(getAttr(sp.attrs, 'level'), 0));
      const key = `${lvl}:${sname.toLowerCase()}`;
      if (seenSpells.has(key)) continue;
      seenSpells.add(key);
      const castsLeft = Math.max(
        1,
        getSignedInt(getAttr(sp.attrs, 'castsleft'), 1)
      );
      spells.push({
        id: `hl-spell-${spells.length + 1}`,
        name: sname,
        level: lvl,
        school: getAttr(sp.attrs, 'schooltext') || '',
        prepared: secTag === 'spellsmemorized' || secTag === 'spelllike' ? castsLeft : 0,
        cast: 0,
        saveType: getAttr(sp.attrs, 'savetext') || undefined,
        dcAbility: castingAbility ?? undefined,
        summary: decodeXml(extractSection(sp.inner, 'description')).slice(0, 320),
      });
    }
  }
  spells.sort((a, b) => {
    const la = Number(a.level ?? 0);
    const lb = Number(b.level ?? 0);
    if (la !== lb) return la - lb;
    return String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, {
      sensitivity: 'base',
    });
  });

  // Gear & Magic Items
  const gear: Array<Record<string, unknown>> = [];
  const seenGear = new Set<string>();
  for (const secTag of ['magicitems', 'gear']) {
    const sec = extractSection(charXml, secTag);
    for (const ib of extractAllBlocks(sec, 'item')) {
      const iname = getAttr(ib.attrs, 'name');
      if (!iname) continue;
      if (seenGear.has(iname.toLowerCase())) continue;
      seenGear.add(iname.toLowerCase());
      const qty = Math.max(1, getSignedInt(getAttr(ib.attrs, 'quantity'), 1));
      const wAttrs = extractTagOpenAttrs(ib.inner, 'weight');
      const weight = parseFloat(getAttr(wAttrs, 'value')) || 0;
      gear.push({
        id: `hl-gear-${gear.length + 1}`,
        name: iname,
        kind: 'gear',
        quantity: qty,
        weight,
        summary: decodeXml(extractSection(ib.inner, 'description')).slice(0, 320),
      });
    }
  }

  // Personal Bio & Money
  const personalAttrs = extractTagOpenAttrs(charXml, 'personal');
  const personalSec = extractSection(charXml, 'personal');
  const bioDesc = decodeXml(extractSection(personalSec, 'description')).trim();
  const moneyAttrs = extractTagOpenAttrs(charXml, 'money');
  const xpAttrs = extractTagOpenAttrs(charXml, 'xp');
  const crAttrs = extractTagOpenAttrs(charXml, 'challengerating');

  const drSec = extractSection(charXml, 'damagereduction');
  const drList = extractAllBlocks(drSec, 'special')
    .map((s) => getAttr(s.attrs, 'shortname') || getAttr(s.attrs, 'name'))
    .filter(Boolean)
    .join(', ');

  const data: Record<string, unknown> = {
    ownerId: options.ownerId,
    category: options.category,
    name,
    race,
    alignment,
    size,
    ...(getAttr(crAttrs, 'text') ? { cr: getAttr(crAttrs, 'text') } : {}),
    classes,
    tokenColor: options.category === 'pc' ? '#22c55e' : '#f59e0b',
    tokenSize: 40,
    ...(options.avatarUrl ? { avatarUrl: options.avatarUrl } : {}),
    abilities: { base, racial, enhancement, temp, misc },
    hp: { max: maxHp, current: curHp, nonlethal, temp: 0 },
    speedFt,
    initMisc,
    saveMisc,
    castingAbility,
    casterLevel,
    senses,
    languages,
    skills,
    attacks,
    acItems,
    feats,
    traits,
    racialAbilities,
    templateAbilities,
    factionAbilities,
    specialAbilities,
    spells,
    gear,
    notes: options.masterName
      ? `Minion of ${options.masterName}${bioDesc ? `\n\n${bioDesc}` : ''}`
      : bioDesc,
    bio: {
      player: player || undefined,
      deity: deity || undefined,
      gender: getAttr(personalAttrs, 'gender') || undefined,
      age: getAttr(personalAttrs, 'age') || undefined,
      hair: getAttr(personalAttrs, 'hair') || undefined,
      eyes: getAttr(personalAttrs, 'eyes') || undefined,
      dr: drList || undefined,
      xp: getSignedInt(getAttr(xpAttrs, 'total'), 0) || undefined,
      money: {
        pp: getSignedInt(getAttr(moneyAttrs, 'pp'), 0),
        gp: getSignedInt(getAttr(moneyAttrs, 'gp'), 0),
        sp: getSignedInt(getAttr(moneyAttrs, 'sp'), 0),
        cp: getSignedInt(getAttr(moneyAttrs, 'cp'), 0),
      },
      speeds: { armorFt },
    },
  };

  return {
    data,
    isMinion: options.isMinion,
    masterName: options.masterName,
  };
}

function parseHeroXmlDocument(
  xml: string,
  options: {
    ownerId: number | null;
    category: 'pc' | 'npc' | 'mob';
    avatarUrl: string | null;
    includeMinions: boolean;
  }
): ParsedHeroLabCharacter[] {
  const results: ParsedHeroLabCharacter[] = [];
  // Extract top-level <character> inside <public> (and any nested <minions><character>)
  const minionsStart = xml.search(/<minions\b/i);
  const mainXml = minionsStart >= 0 ? xml.slice(0, minionsStart) : xml;
  const charAttrs = extractTagOpenAttrs(mainXml, 'character');
  if (!charAttrs) return results;

  const mainHero = parseSingleHeroXml(mainXml, charAttrs, {
    ownerId: options.ownerId,
    category: options.category,
    avatarUrl: options.avatarUrl,
    isMinion: false,
  });
  results.push(mainHero);

  if (options.includeMinions && minionsStart >= 0) {
    const minionsSec = extractSection(xml.slice(minionsStart), 'minions');
    const minionBlocks = extractAllBlocks(minionsSec, 'character');
    for (const mb of minionBlocks) {
      results.push(
        parseSingleHeroXml(mb.inner, mb.attrs, {
          ownerId: options.ownerId,
          category: 'npc',
          avatarUrl: null,
          isMinion: true,
          masterName: String(mainHero.data.name || 'Master'),
        })
      );
    }
  }

  return results;
}

export function parseHeroLabBuffer(
  buf: Buffer,
  options: {
    filename: string;
    ownerId: number | null;
    category: 'pc' | 'npc' | 'mob';
    includeMinions?: boolean;
    savePortraits?: boolean;
  }
): ParsedHeroLabCharacter[] {
  const includeMinions = options.includeMinions !== false;
  const savePortraits = options.savePortraits !== false;
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;

  if (!isZip) {
    // Plain Hero Lab XML export
    const xml = buf.toString('utf8');
    return parseHeroXmlDocument(xml, {
      ownerId: options.ownerId,
      category: options.category,
      avatarUrl: null,
      includeMinions,
    });
  }

  const entries = readZipEntries(buf);
  const xmlEntries = entries.filter((e) =>
    /^statblocks_xml\/.+\.xml$/i.test(e.name)
  );
  const imgEntries = entries.filter((e) =>
    /^images\/.+\.(png|jpg|jpeg|webp)$/i.test(e.name)
  );

  const results: ParsedHeroLabCharacter[] = [];

  for (let i = 0; i < xmlEntries.length; i++) {
    const xe = xmlEntries[i];
    const xmlBuf = extractZipEntryBuffer(buf, xe);
    if (!xmlBuf) continue;
    const xml = xmlBuf.toString('utf8');

    // Match portrait image by hero index prefix (e.g. statblocks_xml/1_Name.xml -> images/1_1_Name.jpg)
    let avatarUrl: string | null = null;
    if (savePortraits && imgEntries.length > 0) {
      const baseName = path.basename(xe.name, '.xml');
      const idxPrefix = baseName.split('_')[0];
      const matchedImg =
        imgEntries.find((ie) =>
          path.basename(ie.name).startsWith(`${idxPrefix}_`)
        ) ?? (xmlEntries.length === 1 ? imgEntries[0] : undefined);

      if (matchedImg) {
        const imgBuf = extractZipEntryBuffer(buf, matchedImg);
        if (imgBuf && imgBuf.length > 0) {
          const ext = path.extname(matchedImg.name).slice(1) || 'jpg';
          avatarUrl = savePortraitBuffer(imgBuf, ext);
        }
      }
    }

    results.push(
      ...parseHeroXmlDocument(xml, {
        ownerId: options.ownerId,
        category: options.category,
        avatarUrl,
        includeMinions,
      })
    );
  }

  return results;
}
