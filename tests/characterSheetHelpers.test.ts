import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCodexSearchQueries, sortSpells } from '../src/pf1e/calc.ts';

test('sortSpells orders by level 0-9 then A-Z case-insensitively', () => {
  const unsorted = [
    { name: 'Shield', level: 1 },
    { name: 'Scorching Ray', level: 2 },
    { name: 'Ray of Frost', level: 0 },
    { name: 'Magic Missile', level: 1 },
    { name: 'arcane mark', level: 0 },
    { name: 'Grease', level: 1 },
    { name: 'Detect Magic', level: 0 },
    { name: 'Ant Haul', level: 1 },
    { name: 'Wish', level: 9 },
  ];
  const sorted = sortSpells(unsorted);
  assert.deepEqual(
    sorted.map((s) => `${s.level}:${s.name}`),
    [
      '0:arcane mark',
      '0:Detect Magic',
      '0:Ray of Frost',
      '1:Ant Haul',
      '1:Grease',
      '1:Magic Missile',
      '1:Shield',
      '2:Scorching Ray',
      '9:Wish',
    ]
  );
});

test('buildCodexSearchQueries normalizes magic items, enhancements, and Hero Lab tags', () => {
  assert.ok(
    buildCodexSearchQueries('Wand of magic missile (CL 3, 25/50)').some(
      (q) => q.toLowerCase() === 'magic missile'
    )
  );
  assert.ok(
    buildCodexSearchQueries('Bracers of armor +1').some(
      (q) => q.toLowerCase() === 'bracers of armor'
    )
  );
  assert.ok(
    buildCodexSearchQueries('Masterwork short sword').some(
      (q) => q.toLowerCase() === 'short sword'
    )
  );
  assert.ok(
    buildCodexSearchQueries('Potion of restoration, lesser').some(
      (q) => q.toLowerCase() === 'lesser restoration'
    )
  );
  assert.ok(
    buildCodexSearchQueries("Cat's Luck (1/day) (Ex)", 'Catfolk').some(
      (q) => q.toLowerCase() === 'catfolk'
    )
  );
});
