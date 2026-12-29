import type {
  Pf1eAttackEntry,
  Pf1eCharacter,
  Pf1eSize,
  Token,
  WallSegment,
} from '../types';
import { getWallSegments } from '../wallTools';
import { calculateCharacterStats } from './calc';

export interface FlankingEvaluation {
  isFlanking: boolean;
  attackBonus: number;
  targetTokenId: number | null;
  targetName: string | null;
  allyNames: string[];
  negatedReason: string | null;
  sneakAttackDice: string | null;
  extraDamageTypes: string[];
  notes: string[];
}

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const REACH_WEAPON_RE =
  /\b(longspear|glaive|ranseur|guisarme|halberd|lance|whip|fauchard|bardiche|bec de corbin|bill|lucerne hammer|naginata|reach)\b/i;
const UNARMED_RE = /\b(unarmed|gauntlet|cestus|brass knuckles)\b/i;
const NATURAL_RE =
  /\b(bite|claw|claws|slam|gore|talon|talons|wing|tail|tentacle|sting|hoof|pincer)\b/i;

export function getSizeSquares(size?: Pf1eSize | string): number {
  switch (size) {
    case 'Large':
      return 2;
    case 'Huge':
      return 3;
    case 'Gargantuan':
      return 4;
    case 'Colossal':
      return 6;
    default:
      return 1;
  }
}

function getNaturalReachSquares(size?: Pf1eSize | string): number {
  switch (size) {
    case 'Fine':
    case 'Diminutive':
    case 'Tiny':
      return 0;
    case 'Large':
      return 2;
    case 'Huge':
      return 3;
    case 'Gargantuan':
      return 4;
    case 'Colossal':
      return 6;
    case 'Small':
    case 'Medium':
    default:
      return 1;
  }
}

function getTokenBox(
  tok: Token,
  char: Pf1eCharacter | undefined,
  gridSize: number
): Box {
  const squares = char?.size
    ? getSizeSquares(char.size)
    : Math.max(1, Math.round(((tok.size ?? gridSize * 0.4) * 2) / gridSize));
  const half = (squares * gridSize) / 2;
  return {
    minX: tok.x - half,
    maxX: tok.x + half,
    minY: tok.y - half,
    maxY: tok.y + half,
  };
}

function hasTextRule(char: Pf1eCharacter | undefined, pattern: RegExp): boolean {
  if (!char) return false;
  if (char.feats.some((f) => pattern.test(f.name) || pattern.test(f.summary ?? ''))) {
    return true;
  }
  if (
    char.specialAbilities.some(
      (s) => pattern.test(s.name) || pattern.test(s.summary ?? '')
    )
  ) {
    return true;
  }
  if (pattern.test(char.notes ?? '')) return true;
  return false;
}

function getClassLevel(char: Pf1eCharacter | undefined, re: RegExp): number {
  if (!char) return 0;
  return char.classes
    .filter((c) => re.test(c.name))
    .reduce((sum, c) => sum + (c.level || 0), 0);
}

function areAllies(
  tokA: Token,
  charA: Pf1eCharacter | undefined,
  tokB: Token,
  charB: Pf1eCharacter | undefined
): boolean {
  if (charA && charB) {
    if (charA.category === 'mob' && charB.category === 'mob') return true;
    if (
      (charA.category === 'pc' || charA.category === 'npc') &&
      (charB.category === 'pc' || charB.category === 'npc')
    ) {
      return true;
    }
    return false;
  }
  if (tokA.ownerId && tokB.ownerId && tokA.ownerId === tokB.ownerId) return true;
  return tokA.color.toLowerCase() === tokB.color.toLowerCase();
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const orient = (
    p1x: number,
    p1y: number,
    p2x: number,
    p2y: number,
    p3x: number,
    p3y: number
  ) => (p2x - p1x) * (p3y - p1y) - (p2y - p1y) * (p3x - p1x);
  const onSeg = (
    p1x: number,
    p1y: number,
    p2x: number,
    p2y: number,
    qx: number,
    qy: number
  ) =>
    qx >= Math.min(p1x, p2x) - 1e-6 &&
    qx <= Math.max(p1x, p2x) + 1e-6 &&
    qy >= Math.min(p1y, p2y) - 1e-6 &&
    qy <= Math.max(p1y, p2y) + 1e-6;

  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);

  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) < 1e-6 && onSeg(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) < 1e-6 && onSeg(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) < 1e-6 && onSeg(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) < 1e-6 && onSeg(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function hasBlockingWall(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  walls: WallSegment[]
): boolean {
  for (const w of walls) {
    if (w.type === 'door' && w.open) continue;
    for (const seg of getWallSegments(w)) {
      if (segmentsIntersect(x1, y1, x2, y2, seg.x1, seg.y1, seg.x2, seg.y2)) {
        return true;
      }
    }
  }
  return false;
}

function segmentCrossesOppositeBorders(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  box: Box,
  gridSize: number
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (
    !clip(-dx, ax - box.minX) ||
    !clip(dx, box.maxX - ax) ||
    !clip(-dy, ay - box.minY) ||
    !clip(dy, box.maxY - ay)
  ) {
    return false;
  }

  if (t1 <= t0 + 1e-6) return false;

  const eps = Math.max(0.5, gridSize * 0.02);
  const ex0 = ax + t0 * dx;
  const ey0 = ay + t0 * dy;
  const ex1 = ax + t1 * dx;
  const ey1 = ay + t1 * dy;

  const enterLeft = Math.abs(ex0 - box.minX) <= eps;
  const enterRight = Math.abs(ex0 - box.maxX) <= eps;
  const enterTop = Math.abs(ey0 - box.minY) <= eps;
  const enterBottom = Math.abs(ey0 - box.maxY) <= eps;

  const exitLeft = Math.abs(ex1 - box.minX) <= eps;
  const exitRight = Math.abs(ex1 - box.maxX) <= eps;
  const exitTop = Math.abs(ey1 - box.minY) <= eps;
  const exitBottom = Math.abs(ey1 - box.maxY) <= eps;

  return (
    (enterLeft && exitRight) ||
    (enterRight && exitLeft) ||
    (enterTop && exitBottom) ||
    (enterBottom && exitTop)
  );
}

function getWeaponReachRange(
  char: Pf1eCharacter | undefined,
  atk: Pf1eAttackEntry | undefined
): { minSq: number; maxSq: number; canThreaten: boolean; isRanged: boolean } {
  const natReach = getNaturalReachSquares(char?.size);
  const lungeBonus = hasTextRule(char, /\blunge\b/i) ? 1 : 0;

  if (!atk) {
    // General threatening check for an ally: can threaten if they have any melee weapon,
    // natural attack, Monk level, Improved Unarmed Strike, or Snap Shot.
    const hasMeleeWeapon =
      char?.attacks.some(
        (a) =>
          a.kind === 'melee' &&
          (!UNARMED_RE.test(a.name) ||
            hasTextRule(char, /\bimproved unarmed strike\b/i) ||
            getClassLevel(char, /\bmonk\b/i) > 0)
      ) ?? true;
    const hasReachWeapon =
      char?.attacks.some(
        (a) =>
          a.kind === 'melee' &&
          (REACH_WEAPON_RE.test(a.name) || REACH_WEAPON_RE.test(a.notes ?? ''))
      ) ?? false;
    const hasSnapShot = hasTextRule(char, /\bsnap shot\b/i);

    if (!hasMeleeWeapon && !hasSnapShot) {
      return { minSq: 0, maxSq: 0, canThreaten: false, isRanged: false };
    }
    const maxSq = hasReachWeapon
      ? Math.max(2, natReach * 2) + lungeBonus
      : natReach + lungeBonus;
    return {
      minSq: 0,
      maxSq: Math.max(natReach, maxSq),
      canThreaten: maxSq > 0 || natReach === 0,
      isRanged: false,
    };
  }

  if (atk.kind === 'ranged') {
    const hasGreaterSnap = hasTextRule(char, /\bgreater snap shot\b/i);
    const hasImpSnap = hasTextRule(char, /\bimproved snap shot\b/i);
    const hasSnap = hasTextRule(char, /\bsnap shot\b/i);
    const hasRangedFlank = hasTextRule(char, /\branged flank|enfilading\b/i);
    if (hasGreaterSnap) {
      return { minSq: 0, maxSq: 3, canThreaten: true, isRanged: true };
    }
    if (hasImpSnap) {
      return { minSq: 0, maxSq: 2, canThreaten: true, isRanged: true };
    }
    if (hasSnap) {
      return { minSq: 0, maxSq: 1, canThreaten: true, isRanged: true };
    }
    if (hasRangedFlank) {
      return { minSq: 0, maxSq: 6, canThreaten: true, isRanged: true };
    }
    return { minSq: 0, maxSq: 0, canThreaten: false, isRanged: true };
  }

  // Melee attack
  const isUnarmedOnly =
    UNARMED_RE.test(atk.name) && !NATURAL_RE.test(atk.name);
  const canUnarmedThreaten =
    hasTextRule(char, /\bimproved unarmed strike\b/i) ||
    getClassLevel(char, /\bmonk|brawler\b/i) > 0;
  if (isUnarmedOnly && !canUnarmedThreaten) {
    return { minSq: 0, maxSq: 0, canThreaten: false, isRanged: false };
  }

  const isReach =
    REACH_WEAPON_RE.test(atk.name) || REACH_WEAPON_RE.test(atk.notes ?? '');
  if (isReach) {
    const reachMax = Math.max(2, natReach * 2) + lungeBonus;
    const isWhip = /\bwhip\b/i.test(atk.name);
    return {
      minSq: isWhip ? 0 : natReach,
      maxSq: reachMax,
      canThreaten: true,
      isRanged: false,
    };
  }

  return {
    minSq: 0,
    maxSq: natReach + lungeBonus,
    canThreaten: true,
    isRanged: false,
  };
}

function canThreatenBox(
  attackerTok: Token,
  attackerChar: Pf1eCharacter | undefined,
  targetBox: Box,
  gridSize: number,
  walls: WallSegment[],
  atk?: Pf1eAttackEntry
): boolean {
  const reach = getWeaponReachRange(attackerChar, atk);
  if (!reach.canThreaten) return false;

  const aBox = getTokenBox(attackerTok, attackerChar, gridSize);
  const gapX = Math.max(0, aBox.minX - targetBox.maxX, targetBox.minX - aBox.maxX);
  const gapY = Math.max(0, aBox.minY - targetBox.maxY, targetBox.minY - aBox.maxY);
  const maxGap = Math.max(gapX, gapY);

  if (reach.maxSq === 0) {
    // Fine/Diminutive/Tiny 0-ft reach must share the target's square
    const centerInBox =
      attackerTok.x >= targetBox.minX - 0.1 * gridSize &&
      attackerTok.x <= targetBox.maxX + 0.1 * gridSize &&
      attackerTok.y >= targetBox.minY - 0.1 * gridSize &&
      attackerTok.y <= targetBox.maxY + 0.1 * gridSize;
    if (!centerInBox) return false;
  } else {
    const maxAllowedGap = (reach.maxSq - 1 + 0.2) * gridSize;
    if (maxGap > maxAllowedGap) return false;
    if (reach.minSq > 0) {
      const minRequiredGap = (reach.minSq - 0.2) * gridSize;
      if (maxGap < minRequiredGap && reach.minSq >= 1) {
        // Adjacent square is inside dead zone of a reach weapon unless target is >=2 squares away
        const adjacentOnly = maxGap <= 0.2 * gridSize;
        if (adjacentOnly) return false;
      }
    }
  }

  const targetCenterX = (targetBox.minX + targetBox.maxX) / 2;
  const targetCenterY = (targetBox.minY + targetBox.maxY) / 2;
  if (
    hasBlockingWall(
      attackerTok.x,
      attackerTok.y,
      targetCenterX,
      targetCenterY,
      walls
    )
  ) {
    return false;
  }

  return true;
}

function checkDefenderNegatesFlanking(
  defenderChar: Pf1eCharacter | undefined,
  attackerChar: Pf1eCharacter | undefined
): string | null {
  if (!defenderChar) return null;

  if (hasTextRule(defenderChar, /\ball-around vision\b/i)) {
    return 'All-Around Vision';
  }
  if (hasTextRule(defenderChar, /\b(immune to flanking|cannot be flanked)\b/i)) {
    return 'Immune to Flanking';
  }
  if (/\booze\b/i.test(defenderChar.race ?? '')) {
    return 'Ooze (Immune to Flanking)';
  }

  const hasImpUncanny =
    hasTextRule(defenderChar, /\bimproved uncanny dodge\b/i) ||
    getClassLevel(defenderChar, /\bbarbarian\b/i) >= 5 ||
    getClassLevel(defenderChar, /\b(rogue|ninja)\b/i) >= 8 ||
    getClassLevel(defenderChar, /\bassassin\b/i) >= 5;

  if (hasImpUncanny) {
    const defLevel = calculateCharacterStats(defenderChar).totalLevel;
    const rogueFlankLvl = getClassLevel(
      attackerChar,
      /\b(rogue|ninja|slayer|vivisectionist)\b/i
    );
    if (rogueFlankLvl < defLevel + 4) {
      return 'Improved Uncanny Dodge';
    }
  }

  return null;
}

function getSneakAttackDice(
  attackerChar: Pf1eCharacter,
  defenderChar: Pf1eCharacter | undefined,
  atk: Pf1eAttackEntry
): string | null {
  if (
    defenderChar &&
    hasTextRule(
      defenderChar,
      /\b(immune to sneak attack|immune to precision)\b/i
    )
  ) {
    return null;
  }
  // If user already toggled on a Sneak Attack mod on this weapon, don't double-count
  const alreadyHasSneakMod = (atk.mods ?? []).some(
    (m) => m.enabled && /\bsneak\b/i.test(m.name)
  );
  if (alreadyHasSneakMod) return null;

  const rogueLvl = getClassLevel(
    attackerChar,
    /\b(rogue|unchained rogue|ninja|vivisectionist)\b/i
  );
  const slayerLvl = getClassLevel(attackerChar, /\bslayer\b/i);
  let totalDice =
    (rogueLvl > 0 ? Math.ceil(rogueLvl / 2) : 0) +
    (slayerLvl >= 3 ? Math.floor(slayerLvl / 3) : 0);

  const textSources = [
    ...attackerChar.feats.map((f) => `${f.name} ${f.summary ?? ''}`),
    ...attackerChar.specialAbilities.map((s) => `${s.name} ${s.summary ?? ''}`),
    attackerChar.notes ?? '',
    atk.notes ?? '',
  ];
  for (const src of textSources) {
    const m = src.match(/sneak\s+attack\s*\+?(\d+)d6/i);
    if (m) {
      totalDice = Math.max(totalDice, Number(m[1]));
    }
  }

  return totalDice > 0 ? `${totalDice}d6` : null;
}

export function evaluateFlankingForAttack(
  attackerTok: Token | undefined,
  attackerChar: Pf1eCharacter,
  atk: Pf1eAttackEntry,
  allTokens: Token[],
  charById: Map<number, Pf1eCharacter>,
  walls: WallSegment[],
  gridSize: number
): FlankingEvaluation {
  const empty: FlankingEvaluation = {
    isFlanking: false,
    attackBonus: 0,
    targetTokenId: null,
    targetName: null,
    allyNames: [],
    negatedReason: null,
    sneakAttackDice: null,
    extraDamageTypes: [],
    notes: [],
  };

  if (!attackerTok || gridSize <= 0) return empty;
  const reach = getWeaponReachRange(attackerChar, atk);
  if (!reach.canThreaten) return empty;

  const attackerGangUp = hasTextRule(attackerChar, /\bgang up\b/i);
  const attackerOutflank = hasTextRule(attackerChar, /\boutflank\b/i);
  const attackerPackFlanking = hasTextRule(attackerChar, /\bpack flanking\b/i);
  const attackerPreciseStrike = hasTextRule(attackerChar, /\bprecise strike\b/i);
  const hasMenacing = /\bmenacing\b/i.test(`${atk.name} ${atk.notes ?? ''}`);

  let bestNegated: string | null = null;

  for (const targetTok of allTokens) {
    if (targetTok.id === attackerTok.id) continue;
    const targetChar = targetTok.characterId
      ? charById.get(targetTok.characterId)
      : undefined;
    if (areAllies(attackerTok, attackerChar, targetTok, targetChar)) continue;

    const targetBox = getTokenBox(targetTok, targetChar, gridSize);
    if (
      !canThreatenBox(
        attackerTok,
        attackerChar,
        targetBox,
        gridSize,
        walls,
        atk
      )
    ) {
      continue;
    }

    const threateningAllies: Array<{ tok: Token; char?: Pf1eCharacter }> = [];
    const oppositeAllies: Array<{ tok: Token; char?: Pf1eCharacter }> = [];

    for (const allyTok of allTokens) {
      if (allyTok.id === attackerTok.id || allyTok.id === targetTok.id) continue;
      const allyChar = allyTok.characterId
        ? charById.get(allyTok.characterId)
        : undefined;
      if (!areAllies(attackerTok, attackerChar, allyTok, allyChar)) continue;
      if (!canThreatenBox(allyTok, allyChar, targetBox, gridSize, walls)) {
        continue;
      }
      threateningAllies.push({ tok: allyTok, char: allyChar });
      const attackerBox = getTokenBox(attackerTok, attackerChar, gridSize);
      const allyBox = getTokenBox(allyTok, allyChar, gridSize);
      const allyAdjacent =
        Math.max(
          0,
          attackerBox.minX - allyBox.maxX,
          allyBox.minX - attackerBox.maxX,
          attackerBox.minY - allyBox.maxY,
          allyBox.minY - attackerBox.maxY
        ) <=
        0.2 * gridSize;

      if (
        segmentCrossesOppositeBorders(
          attackerTok.x,
          attackerTok.y,
          allyTok.x,
          allyTok.y,
          targetBox,
          gridSize
        ) ||
        (attackerPackFlanking && allyAdjacent)
      ) {
        oppositeAllies.push({ tok: allyTok, char: allyChar });
      }
    }

    const flankers =
      oppositeAllies.length > 0
        ? oppositeAllies
        : attackerGangUp && threateningAllies.length >= 2
        ? threateningAllies
        : [];

    if (flankers.length === 0) continue;

    const negated = checkDefenderNegatesFlanking(targetChar, attackerChar);
    if (negated) {
      bestNegated = negated;
      continue;
    }

    const bothOutflank =
      attackerOutflank &&
      flankers.some((a) => hasTextRule(a.char, /\boutflank\b/i));
    const allyMenacing = flankers.some((a) =>
      Boolean(
        a.char?.attacks?.some((w) =>
          /\bmenacing\b/i.test(`${w.name} ${w.notes ?? ''}`)
        )
      )
    );
    const attackBonus =
      (bothOutflank ? 4 : 2) + (hasMenacing || allyMenacing ? 2 : 0);

    const extraDamageDice: string[] = [];
    const extraDamageTypes: string[] = [];
    const notes: string[] = [];

    const sneak = getSneakAttackDice(attackerChar, targetChar, atk);
    if (sneak) {
      extraDamageDice.push(sneak);
      extraDamageTypes.push('precision');
      notes.push(`+${sneak} Sneak Attack`);
    }

    if (
      attackerPreciseStrike &&
      flankers.some((a) => hasTextRule(a.char, /\bprecise strike\b/i))
    ) {
      extraDamageDice.push('1d6');
      if (!extraDamageTypes.includes('precision')) {
        extraDamageTypes.push('precision');
      }
      notes.push('+1d6 Precise Strike');
    }

    return {
      isFlanking: true,
      attackBonus,
      targetTokenId: targetTok.id,
      targetName: targetTok.label,
      allyNames: flankers.map((f) => f.tok.label),
      negatedReason: null,
      sneakAttackDice:
        extraDamageDice.length > 0 ? extraDamageDice.join(' + ') : null,
      extraDamageTypes,
      notes,
    };
  }

  if (bestNegated) {
    return { ...empty, negatedReason: bestNegated };
  }

  return empty;
}
