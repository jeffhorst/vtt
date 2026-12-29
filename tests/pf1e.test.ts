import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCharacterStats,
  syncClassSkills,
} from '../src/pf1e/calc.ts';
import type { Pf1eCharacter } from '../src/types.ts';
import { parseBestiaryToCharacter } from '../server/bestiaryParser.ts';
import { parseHeroLabBuffer } from '../server/heroLabParser.ts';

function makeBlankChar(overrides: Partial<Pf1eCharacter> = {}): Pf1eCharacter {
  const zeros = () => ({ str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 });
  return {
    id: 1,
    ownerId: 1,
    category: 'pc',
    name: 'Test Char',
    race: 'Human',
    alignment: 'N',
    size: 'Medium',
    classes: [],
    abilities: {
      base: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
      racial: zeros(),
      enhancement: zeros(),
      temp: zeros(),
      misc: zeros(),
    },
    hp: { max: 10, current: 10, temp: 0, nonlethal: 0 },
    speed: { land: 30 },
    initMisc: 0,
    saveMisc: { fort: 0, ref: 0, will: 0 },
    acItems: [],
    attacks: [],
    skills: [],
    feats: [],
    traits: [],
    specialAbilities: [],
    spells: [],
    spellSlots: {},
    gear: [],
    conditions: [],
    buffs: [],
    notes: '',
    ...overrides,
  };
}

test('PF1e calc: non-stacking AC types take highest bonus', () => {
  const ch = makeBlankChar({
    name: 'AC Test',
    acItems: [
      {
        id: 'a1',
        name: 'Chain Shirt',
        kind: 'armor',
        acBonus: 4,
        maxDex: 4,
        armorCheckPenalty: -2,
        arcaneSpellFailure: 20,
        equipped: true,
      },
      {
        id: 'a2',
        name: 'Mage Armor',
        kind: 'armor',
        acBonus: 6,
        maxDex: null,
        armorCheckPenalty: 0,
        arcaneSpellFailure: 0,
        equipped: true,
      },
      {
        id: 'd1',
        name: 'Dodge 1',
        kind: 'dodge',
        acBonus: 1,
        maxDex: null,
        armorCheckPenalty: 0,
        arcaneSpellFailure: 0,
        equipped: true,
      },
      {
        id: 'd2',
        name: 'Dodge 2',
        kind: 'dodge',
        acBonus: 2,
        maxDex: null,
        armorCheckPenalty: 0,
        arcaneSpellFailure: 0,
        equipped: true,
      },
    ],
  });
  const calc = calculateCharacterStats(ch);
  assert.equal(calc.ac.armor, 6);
  assert.equal(calc.ac.dodge, 3);
  assert.equal(calc.ac.total, 19);
});

test('PF1e calc: gmOverrides.bab flows into CMB, CMD, and attacks', () => {
  const ch = makeBlankChar({
    name: 'BAB Override',
    category: 'mob',
    gmOverrides: { bab: 8 },
    attacks: [
      {
        id: 'atk1',
        name: 'Longsword',
        kind: 'melee',
        attackAbility: 'str',
        damageAbility: 'str',
        damageDice: '1d8',
        critRange: 19,
        critMult: 2,
        damageType: 'slashing',
        enhancement: 1,
      },
    ],
  });
  ch.abilities.base.str = 14; // +2
  ch.abilities.base.dex = 12; // +1
  const calc = calculateCharacterStats(ch);
  assert.equal(calc.bab, 8);
  assert.deepEqual(calc.iterativeBab, [8, 3]);
  assert.equal(calc.cmb, 10); // 8 + 2
  assert.equal(calc.cmd, 21); // 10 + 8 + 2 + 1
  assert.equal(calc.attacks[0].primaryBonus, 11); // 8 + 2 + 1
  assert.deepEqual(calc.attacks[0].iteratives, [11, 6]);
});

test('PF1e calc: two-handed negative STR is not penalized by 1.5x', () => {
  const ch = makeBlankChar({
    name: 'Weak 2H',
    attacks: [
      {
        id: 'atk1',
        name: 'Greatsword',
        kind: 'melee',
        attackAbility: 'str',
        damageAbility: 'str',
        damageDice: '2d6',
        critRange: 19,
        critMult: 2,
        damageType: 'slashing',
        enhancement: 0,
        twoHanded: true,
      },
    ],
  });
  ch.abilities.base.str = 8; // -1
  const calc = calculateCharacterStats(ch);
  assert.equal(calc.attacks[0].damageBonus, -1);
});

test('PF1e calc: syncClassSkills uses word boundaries (antipaladin != paladin)', () => {
  const ch = makeBlankChar({
    name: 'Antipaladin',
    category: 'npc',
    classes: [
      {
        name: 'Antipaladin',
        level: 1,
        hd: 10,
        babProgression: 'full',
        fortGood: true,
        refGood: false,
        willGood: true,
      },
    ],
  });
  // Antipaladin is not in PF1E_CLASS_SKILLS; must not falsely match "paladin"
  const changed = syncClassSkills(ch);
  assert.equal(changed, false);
});

test('Bestiary parser: saves match statblock without synthetic BAB inflation and damage does not double-add STR', () => {
  const html = `
    <p>CR 3</p>
    <p>CE Large monstrous humanoid</p>
    <p>Init +2; Senses darkvision 60 ft.; Perception +8</p>
    <p>AC 18, touch 12, flat-footed 16 (+4 armor, +2 natural, +1 deflection, +1 dodge, -1 size, +2 Dex)</p>
    <p>hp 45 (6d10+12)</p>
    <p>Fort +5, Ref +7, Will +6</p>
    <p>Melee greataxe +10 (1d12+6/x3)</p>
    <p>Str 18, Dex 14, Con 14, Int 10, Wis 12, Cha 8</p>
    <p>Base Atk +6; CMB +11; CMD 23</p>
  `;
  const parsed = parseBestiaryToCharacter({
    title: 'Test Brute',
    contentHtml: html,
    ownerId: 1,
    category: 'mob',
  });
  const calc = calculateCharacterStats(parsed as unknown as Pf1eCharacter);
  assert.equal(calc.saves.fort, 5);
  assert.equal(calc.saves.ref, 7);
  assert.equal(calc.saves.will, 6);
  assert.equal(calc.attacks[0].damageRollExpr, '1d12+6');
});

test('HeroLab parser: rejects malformed or non-ZIP buffer cleanly without crashing', () => {
  const result = parseHeroLabBuffer(Buffer.from('not a valid zip archive'), {
    filename: 'bad.por',
    ownerId: 1,
    category: 'pc',
    savePortraits: false,
  });
  assert.deepEqual(result, []);
});
