export type ToolMode =
  | 'select'
  | 'pan'
  | 'ruler'
  | 'aoe-cone'
  | 'aoe-radius'
  | 'aoe-line'
  | 'aoe-cube'
  | 'ping'
  | 'fog'
  | 'paint'
  | 'los-wall'
  | 'los-door'
  | 'los-secret-door'
  | 'los-erase'
  | 'place-light'
  | 'draw-ambient-zone'
  | 'place-automation'
  | 'place-object';

export type PaintToolMode =
  | 'brush'
  | 'fill'
  | 'erase'
  | 'text'
  | 'line'
  | 'rect'
  | 'ellipse'
  | 'select-rect';

export type ShapeFillMode = 'outline' | 'fill' | 'both';

export interface PaintState {
  tool: PaintToolMode;
  primaryColor: string;
  secondaryColor: string;
  size: number;
  opacity: number;
  fillMode: ShapeFillMode;
  fontSize: number;
}

export type PaintObject =
  | {
      id: number;
      type: 'brush';
      points: Point[];
      color: string;
      size: number;
      opacity: number;
      rotation?: number;
      hiddenFromPlayers?: boolean;
    }
  | {
      id: number;
      type: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      size: number;
      opacity: number;
      rotation?: number;
      hiddenFromPlayers?: boolean;
    }
  | {
      id: number;
      type: 'rect' | 'ellipse';
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      secondaryColor: string;
      fillMode: ShapeFillMode;
      size: number;
      opacity: number;
      rotation?: number;
      hiddenFromPlayers?: boolean;
    }
  | {
      id: number;
      type: 'text';
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
      opacity: number;
      rotation?: number;
      hiddenFromPlayers?: boolean;
    };

export type FogTool = 'reveal' | 'hide';

export type WallType = 'wall' | 'door';

export type WallDrawMode = 'line' | 'chain' | 'rect' | 'ellipse';

export interface Point {
  x: number;
  y: number;
}

export interface CellCoord {
  col: number;
  row: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface WallSegment extends Segment {
  id: number;
  type: WallType;
  open: boolean;
  secret?: boolean;
  revealed?: boolean;
  mx?: number | null;
  my?: number | null;
  groupId?: string | null;
  version?: number;
}

export interface DraftWall extends Segment {
  pointerId: number;
  type: WallType;
  drawMode?: WallDrawMode;
}

export interface WallChainSession {
  points: Point[];
  groupId: string;
  previewEnd: Point | null;
}

export interface WallSnapIndicator {
  x: number;
  y: number;
  kind: 'endpoint' | 'segment';
}

export interface MapObject {
  id: number;
  name: string;
  assetUrl: string;
  mediaKind: 'image' | 'video';
  handoutId?: number | null;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity?: number;
  hidden?: boolean;
  locked?: boolean;
}

export interface Token {
  id: number;
  ownerId?: number | null;
  controlledBy?: number[] | null;
  characterId?: number | null;
  x: number;
  y: number;
  color: string;
  label: string;
  size?: number;
  vision?: TokenVisionSetting | null;
  hidden?: boolean;
  rotation?: number;
  avatarUrl?: string | null;
  avatarX?: number;
  avatarY?: number;
  avatarZoom?: number;
  version?: number;
}

export interface GridState {
  size: number;
  offsetX: number;
  offsetY: number;
  visible: boolean;
  color?: string;
  opacity?: number;
}

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface FogState {
  enabled: boolean;
  peek: boolean;
  tool: FogTool;
  brushSize: number;
}

export type AmbientLightLevel = 'bright' | 'normal' | 'dim' | 'darkness';

export type VisionMode = 'normal' | 'low-light' | 'darkvision';

export type TokenVisionSetting = 'auto' | VisionMode;

export type LightKind = 'mundane' | 'light-spell' | 'darkness-spell';

export interface LightPreset {
  name: string;
  kind: LightKind;
  spellLevel: number;
  innerRadiusFt: number;
  outerRadiusFt: number;
  color: string;
}

export interface LightSource {
  id: number;
  ownerId: number | null;
  attachedTokenId: number | null;
  name: string;
  kind: LightKind;
  spellLevel: number;
  x: number;
  y: number;
  enabled: boolean;
  innerRadiusFt: number;
  outerRadiusFt: number;
  color: string;
}

export type AmbientZoneShape = 'rect' | 'circle';

export interface AmbientZone {
  id: number;
  name: string;
  shape: AmbientZoneShape;
  ambient: AmbientLightLevel;
  enabled: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PendingAmbientZone {
  shape: AmbientZoneShape;
  ambient: AmbientLightLevel;
}

export interface DraftAmbientZone {
  shape: AmbientZoneShape;
  ambient: AmbientLightLevel;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

export interface LightingState {
  enabled: boolean;
  ambient: AmbientLightLevel;
  visionMode: VisionMode;
  zones: AmbientZone[];
}

export interface LosState {
  enabled: boolean;
  peek: boolean;
  wallSnap?: boolean;
  wallDrawMode?: WallDrawMode;
}

export interface ActiveDrag {
  token: Token;
  offsetX: number;
  offsetY: number;
  startCol: number;
  startRow: number;
}

export interface ActiveRuler {
  startCol: number;
  startRow: number;
  endCol: number;
  endRow: number;
}

export interface VisibilityHit extends Point {
  angle: number;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface GridDetectionResult {
  size: number;
  offsetX: number;
  offsetY: number;
  confidence: number;
}

export interface FloatingWindowOptions {
  title?: string;
  x?: number;
  y?: number;
  w?: number | 'auto';
  h?: number | 'auto';
  tabs?: string[];
  rotatable?: boolean;
  collapsible?: boolean;
  closable?: boolean;
  pinnable?: boolean;
  defaultCollapsed?: boolean;
  defaultPinned?: boolean;
  storageKey?: string;
  onClose?: () => void;
  onPinChange?: (pinned: boolean) => void;
  onMove?: (x: number, y: number) => void;
  resizable?: boolean | 'horizontal';
  dynamicExpand?: boolean;
}

export interface FloatingWindowState {
  x: number;
  y: number;
  w: number | 'auto';
  h: number | 'auto';
  rotation: number;
  collapsed: boolean;
  pinned: boolean;
  activeTab: string | null;
  open: boolean;
  expandDirection?: 'up' | 'down';
}

export interface FloatingWindowInstance {
  win: HTMLElement;
  body: HTMLDivElement;
  tabPanes: Record<string, HTMLDivElement>;
  state: FloatingWindowState;
  render: () => void;
  setOpen: (open: boolean, force?: boolean) => void;
  setPinned: (pinned: boolean) => void;
  setTabVisible?: (tabName: string, visible: boolean) => void;
}

export interface AccordionSection {
  section: HTMLDivElement;
  body: HTMLDivElement;
  header: HTMLDivElement;
}

export type UserRole = 'gm' | 'player';
export type MembershipStatus = 'active' | 'revoked';

export interface UserCampaignAssignment {
  campaignId: number;
  campaignName: string;
  role: UserRole;
}

export interface User {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  isAdmin?: boolean;
  isActive?: boolean;
  campaignId?: number | null;
  membershipStatus?: MembershipStatus;
  createdAt?: string;
  campaigns?: UserCampaignAssignment[];
}

export interface CampaignMember {
  userId: number;
  username: string;
  displayName: string;
  role: UserRole;
  status: MembershipStatus;
}

export interface CampaignSummary {
  id: number;
  name: string;
  createdAt: string;
  myRole: UserRole;
  members: CampaignMember[];
}

export interface AuditLogEntry {
  id: number;
  userId: number | null;
  username: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

export type DiagonalRuleMode = '5-10-5' | '1-1-1' | 'euclidean';

export interface RulesConfig {
  diagonalRule: DiagonalRuleMode;
  feetPerSquare: number;
  allowPlayerDoors: boolean;
}

export interface RuleRecord {
  id: number;
  key: string;
  title: string;
  category: string;
  value: Record<string, unknown>;
  updatedAt: string;
}

export interface SceneSummary {
  id: number;
  name: string;
  isActive: boolean;
  isDefault?: boolean;
  updatedAt: string;
  hasMap: boolean;
}

export interface SyncedCombatEntry {
  key: string;
  label: string;
  tokenIds: number[];
  characterId?: number | null;
  init: number | null;
  hp?: number | null;
  maxHp?: number | null;
  conditions?: string[];
  hidden?: boolean;
}

export interface SyncedCombatState {
  started: boolean;
  round: number;
  activeKey: string | null;
  entries: SyncedCombatEntry[];
}

export interface SceneData {
  id: number;
  name: string;
  seq?: number;
  version?: number;
  isActive: boolean;
  updatedAt: string;
  hasMap: boolean;
  hasFog: boolean;
  hasPaint?: boolean;
  grid: GridState;
  camera: CameraState;
  fog: {
    enabled: boolean;
    peek: boolean;
    brushSize: number;
  };
  los: LosState;
  tokens: Token[];
  walls: WallSegment[];
  paintObjects?: PaintObject[];
  lighting?: {
    enabled: boolean;
    ambient: AmbientLightLevel;
    zones?: AmbientZone[];
  };
  lights?: LightSource[];
  automations?: SceneAutomation[];
  mapObjects?: MapObject[];
  combat?: SyncedCombatState;
}

export type AutomationShapeKind =
  | 'point'
  | 'rect'
  | 'circle'
  | 'cone'
  | 'line'
  | 'attached';

export type AutomationShape =
  | { kind: 'point'; x: number; y: number; rotation?: number }
  | {
      kind: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      rotation?: number;
    }
  | { kind: 'circle'; x: number; y: number; radiusFt: number; rotation?: number }
  | { kind: 'cone'; x: number; y: number; radiusFt: number; angleRad: number }
  | {
      kind: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      widthFt: number;
    }
  | {
      kind: 'attached';
      targetType: 'door' | 'token' | 'light';
      targetId: number;
      radiusFt: number;
      rotation?: number;
    };

export type AutomationTriggerType =
  | 'manual'
  | 'touch'
  | 'action-check'
  | 'proximity-los'
  | 'door-interact'
  | 'combat-turn'
  | 'chained';

export type AutomationTargetFilter = 'pcs' | 'npcs' | 'all';

export type AutomationCheckRollMode = 'prompt' | 'public-auto' | 'secret-gm';

export interface AutomationCheckConfig {
  enabled: boolean;
  checkType: string;
  dc: number;
  rollMode: AutomationCheckRollMode;
  actionLabel?: string;
  revealOnSuccess?: boolean;
  disarmOnSuccess?: boolean;
  halfDamageOnSuccess?: boolean;
}

export interface AutomationTrigger {
  type: AutomationTriggerType;
  touchMode?: 'enter' | 'exit' | 'move-through';
  targetFilter?: AutomationTargetFilter;
  interruptMovement?: boolean;
  proximityFt?: number;
  requireLos?: boolean;
  doorId?: number | null;
  blockDoorOpen?: boolean;
  turnTiming?: 'turn-start' | 'turn-end' | 'round-start';
  check?: AutomationCheckConfig;
}

export type VfxPresetKind =
  | 'fireball'
  | 'lightning'
  | 'poison-cloud'
  | 'frost-nova'
  | 'magic-rune'
  | 'pit-collapse'
  | 'dart-volley'
  | 'healing-glow'
  | 'custom-media';

export type SfxPresetKind =
  | 'click'
  | 'explosion'
  | 'stone-grind'
  | 'magic-chime'
  | 'blade-slash'
  | 'alarm-horn'
  | 'custom-url';

export type AutomationAudience = 'all' | 'triggering-player' | 'gm-only';

export type AutomationEffectKind =
  | 'vfx'
  | 'sfx'
  | 'reveal-object'
  | 'handout'
  | 'codex'
  | 'chat-damage'
  | 'lighting-fog'
  | 'teleport'
  | 'camera-shake'
  | 'chain-automation';

export interface AutomationEffect {
  id: string;
  kind: AutomationEffectKind;
  delayMs?: number;
  // VFX
  vfxPreset?: VfxPresetKind;
  mediaUrl?: string;
  durationMs?: number;
  persistent?: boolean;
  radiusFt?: number;
  color?: string;
  // SFX
  sfxPreset?: SfxPresetKind;
  audioUrl?: string;
  volume?: number;
  // Reveal / Mutate Object
  objectType?: 'door' | 'secret-door' | 'paint' | 'token' | 'map-object';
  targetObjectId?: number | null;
  objectAction?: 'reveal' | 'hide' | 'toggle' | 'open' | 'close';
  // Handout
  handoutTitle?: string;
  handoutText?: string;
  handoutImageUrl?: string;
  audience?: AutomationAudience;
  // Codex
  codexQuery?: string;
  // Chat / Damage
  chatMessage?: string;
  damageDice?: string;
  damageType?: string;
  applyDamageToToken?: boolean;
  // Lighting / Fog
  lightingAction?:
    | 'toggle-light'
    | 'enable-light'
    | 'disable-light'
    | 'set-ambient'
    | 'reveal-fog'
    | 'cover-fog';
  targetLightId?: number | null;
  ambientLevel?: AmbientLightLevel;
  // Teleport
  teleportX?: number;
  teleportY?: number;
  // Camera Shake / Pan
  panCamera?: boolean;
  shakeIntensity?: number;
  shakeDurationMs?: number;
  // Chain Automation
  chainAutomationId?: number | null;
  chainAction?: 'fire' | 'enable' | 'disable' | 'toggle' | 'reset' | 'disarm' | 'arm';
}

export interface SceneAutomation {
  id: number;
  name: string;
  enabled: boolean;
  disarmed?: boolean;
  fired: boolean;
  firingMode: 'one-shot' | 'per-turn' | 'repeatable';
  visibility: 'gm-only' | 'spotted' | 'players';
  spotted?: boolean;
  color: string;
  shape: AutomationShape;
  trigger: AutomationTrigger;
  effects: AutomationEffect[];
  failEffects: AutomationEffect[];
}

export interface ActiveVfxInstance {
  id: string;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  radiusPx: number;
  angleRad?: number;
  preset: VfxPresetKind;
  mediaUrl?: string;
  color: string;
  startTime: number;
  durationMs: number;
  persistent?: boolean;
  automationId?: number;
  effectId?: string;
  rectW?: number;
  rectH?: number;
}

export interface ChatMessage {
  id: number;
  senderName: string;
  message: string;
  rollResult: string | null;
  createdAt: string;
}

export interface SavedMapSummary {
  id: number;
  name: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
}

export interface Pf1eRaceTrait {
  name: string;
  description: string;
}

export interface Pf1eRaceStructured {
  kind: 'race';
  abilityMods: Record<string, number>;
  anyAbilityBonus?: number;
  size?: string;
  creatureType?: string;
  baseSpeedFt?: number;
  slowAndSteady?: boolean;
  senses: string[];
  languages?: string;
  traits: Pf1eRaceTrait[];
}

export interface Pf1eRuleSummary {
  id: number;
  slug: string;
  title: string;
  category: string;
  subcategory: string;
  summary: string;
  structured: Pf1eRaceStructured | Record<string, unknown>;
  sourcePath: string;
  isCustom: boolean;
  updatedAt: string;
}

export interface Pf1eRuleDetail extends Pf1eRuleSummary {
  contentHtml: string;
  createdAt: string;
}

export type CharacterCategory = 'pc' | 'npc' | 'mob';
export type AbilityKey = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
export type Pf1eSize =
  | 'Fine'
  | 'Diminutive'
  | 'Tiny'
  | 'Small'
  | 'Medium'
  | 'Large'
  | 'Huge'
  | 'Gargantuan'
  | 'Colossal';

export interface Pf1eClassEntry {
  name: string;
  level: number;
  hd: number;
  babProgression: 'full' | '3/4' | '1/2';
  fortGood: boolean;
  refGood: boolean;
  willGood: boolean;
}

export interface Pf1eSkillEntry {
  name: string;
  ability: AbilityKey;
  ranks: number;
  classSkill: boolean;
  miscMod: number;
  armorCheckPenaltyApplies?: boolean;
}

export interface Pf1eAttackEntry {
  id: string;
  name: string;
  kind: 'melee' | 'ranged';
  attackAbility: AbilityKey;
  damageAbility: AbilityKey | null;
  damageDice: string;
  critRange: number;
  critMult: number;
  damageType: string;
  range?: string;
  ammunition?: string;
  enhancement: number;
  twoHanded?: boolean;
  mods?: Pf1eWeaponMod[];
  notes?: string;
  bonusOverride?: number | null;
}

export interface Pf1eWeaponMod {
  id: string;
  name: string;
  enabled: boolean;
  attackMod?: number;
  damageMod?: string;
  damageType?: string;
}

export type Pf1eBonusType =
  | 'untyped'
  | 'enhancement'
  | 'morale'
  | 'luck'
  | 'sacred'
  | 'profane'
  | 'dodge'
  | 'circumstance'
  | 'resistance'
  | 'insight'
  | 'competence'
  | 'natural'
  | 'deflection'
  | 'armor'
  | 'shield'
  | 'alchemical'
  | 'trait'
  | 'racial';

export interface Pf1eTypedMod {
  id: string;
  target: string;
  type: Pf1eBonusType;
  value: number;
  note?: string;
  enabled: boolean;
}

export interface Pf1eArmorEntry {
  id: string;
  name: string;
  kind: 'armor' | 'shield' | 'natural' | 'deflection' | 'dodge' | 'misc';
  acBonus: number;
  maxDex: number | null;
  armorCheckPenalty: number;
  arcaneSpellFailure: number;
  weight?: number;
  properties?: string;
  equipped: boolean;
  ruleId?: number | null;
  summary?: string;
}

export interface Pf1eSpellEntry {
  id: string;
  name: string;
  level: number;
  school: string;
  prepared: number;
  cast: number;
  saveType?: string;
  dcAbility?: AbilityKey;
  ruleId?: number | null;
  summary?: string;
}

export interface Pf1eFeatureEntry {
  id: string;
  name: string;
  kind: 'feat' | 'trait' | 'special' | 'racial' | 'template' | 'faction' | 'gear';
  ruleId?: number | null;
  summary?: string;
  quantity?: number;
  weight?: number;
}

export interface Pf1eCreationRulesConfig {
  abilityMethod: 'point-buy' | 'standard-array' | 'roll-4d6' | 'manual';
  pointBuyBudget: number;
  hpMethod: 'max' | 'average' | 'half-plus-one' | 'max-first-min-5' | 'manual';
  hpRolls?: number[];
  startingLevel: number;
  startingGold: number;
  maxTraits: number;
  publishers: string[];
  includeBooks: string[];
  excludeBooks: string[];
  excludeTags: string[];
}

export interface Pf1eGmOverrides {
  hpMax?: number | null;
  ac?: number | null;
  touchAc?: number | null;
  flatFootedAc?: number | null;
  bab?: number | null;
  cmb?: number | null;
  cmd?: number | null;
  fort?: number | null;
  ref?: number | null;
  will?: number | null;
  initiative?: number | null;
  speedFt?: number | null;
  ignorePrereqs?: boolean;
  note?: string;
}

export interface Pf1eCatalogItem {
  id: number;
  slug: string;
  title: string;
  category: string;
  subcategory: string;
  summary: string;
  sourceBook: string;
  publisher: string;
  tags: string[];
  structured: Record<string, unknown>;
}

export interface Pf1eCatalogSources {
  sourceBooks: Array<{ name: string; count: number }>;
  publishers: Array<{ name: string; count: number }>;
  kinds: Array<{ name: string; count: number }>;
  tags: Array<{ name: string; count: number }>;
}

export interface Pf1eRuleToggles {
  classSkillBonus: boolean;
  armorCheckPenalty: boolean;
  maxDexCap: boolean;
  sizeModifiers: boolean;
  iterativeAttacks: boolean;
}

export interface Pf1eCharacter {
  id: number;
  ownerId: number | null;
  category: CharacterCategory;
  name: string;
  race: string;
  alignment: string;
  size: Pf1eSize;
  cr?: string;
  classes: Pf1eClassEntry[];
  tokenColor: string;
  tokenSize: number;
  avatarUrl?: string | null;
  avatarX?: number;
  avatarY?: number;
  avatarZoom?: number;
  sourceRuleId?: number | null;
  abilities: {
    base: Record<AbilityKey, number>;
    racial: Record<AbilityKey, number>;
    enhancement: Record<AbilityKey, number>;
    temp: Record<AbilityKey, number>;
    misc: Record<AbilityKey, number>;
  };
  hp: {
    max: number;
    current: number;
    nonlethal: number;
    temp: number;
  };
  speedFt: number;
  initMisc: number;
  saveMisc: {
    fort: number;
    ref: number;
    will: number;
  };
  castingAbility: AbilityKey | null;
  casterLevel: number;
  senses: string[];
  languages: string;
  skills: Pf1eSkillEntry[];
  attacks: Pf1eAttackEntry[];
  acItems: Pf1eArmorEntry[];
  feats: Pf1eFeatureEntry[];
  traits: Pf1eFeatureEntry[];
  racialAbilities?: Pf1eFeatureEntry[];
  templateAbilities?: Pf1eFeatureEntry[];
  factionAbilities?: Pf1eFeatureEntry[];
  specialAbilities: Pf1eFeatureEntry[];
  spells: Pf1eSpellEntry[];
  gear: Pf1eFeatureEntry[];
  notes: string;
  ruleToggles?: Partial<Pf1eRuleToggles>;
  creationRules?: Pf1eCreationRulesConfig;
  gmOverrides?: Pf1eGmOverrides;
  typedMods?: Pf1eTypedMod[];
  sectionNotes?: Record<string, string>;
  bio?: {
    player?: string;
    deity?: string;
    homeland?: string;
    gender?: string;
    age?: string;
    height?: string;
    weight?: string;
    hair?: string;
    eyes?: string;
    dr?: string;
    sr?: number;
    xp?: number;
    nextLevelXp?: number;
    conditionalModifiers?: string;
    spellDomains?: string;
    hiddenSkills?: string[];
    money?: { cp: number; sp: number; gp: number; pp: number };
    speeds?: {
      armorFt?: number;
      flyFt?: number;
      maneuverability?: string;
      swimFt?: number;
      climbFt?: number;
      burrowFt?: number;
    };
  };
  createdAt: string;
  updatedAt: string;
  campaigns?: Array<{
    campaignId: number;
    campaignName: string;
    category: CharacterCategory;
  }>;
}

export interface Pf1eCodexNode {
  id: number;
  parentPath: string;
  nodePath: string;
  label: string;
  isFolder: boolean;
  ruleId: number | null;
  sortOrder: number;
  childCount: number;
}

export type AutomationAssetKind = 'vfx' | 'sfx';

export interface AutomationAsset {
  id: number;
  campaignId: number;
  name: string;
  kind: AutomationAssetKind;
  mime: string;
  url: string;
  externalUrl: string | null;
  sizeBytes: number;
  createdAt: string;
}

export type SpellTemplateKind = 'cone' | 'radius' | 'line' | 'cube';

export interface SpellTemplate {
  id: number;
  kind: SpellTemplateKind;
  x: number;
  y: number;
  sizeFt: number;
  angleRad: number;
  color: string;
  opacity?: number;
  clipWalls?: boolean;
  attachedTokenId?: number | null;
  roundsRemaining?: number | null;
  ownerId: number | null;
}

export interface MapPing {
  id: number;
  x: number;
  y: number;
  color: string;
  label: string;
  createdAt: number;
  durationMs: number;
}

export type HandoutFileKind =
  | 'folder'
  | 'image'
  | 'audio'
  | 'video'
  | 'text'
  | 'log'
  | 'gdoc'
  | 'gsheet'
  | 'gslide'
  | 'pdf'
  | 'url';

export interface HandoutItem {
  id: number;
  campaignId: number;
  parentId: number | null;
  nodeType: 'folder' | 'file';
  fileKind: HandoutFileKind;
  name: string;
  mime: string;
  fileUrl: string | null;
  externalUrl: string | null;
  textContent: string | null;
  sizeBytes: number;
  visibleToPlayers: boolean;
  sortOrder: number;
  tags?: string;
  linkedMapId?: number | null;
  linkedAutomationAssetId?: number | null;
  linkedAvatarFile?: string | null;
  createdAt: string;
  updatedAt: string;
  campaigns?: Array<{
    campaignId: number;
    campaignName: string;
    category: CharacterCategory;
  }>;
}


