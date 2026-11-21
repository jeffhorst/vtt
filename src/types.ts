export type ToolMode =
  | 'select'
  | 'pan'
  | 'ruler'
  | 'fog'
  | 'paint'
  | 'los-wall'
  | 'los-door'
  | 'los-secret-door'
  | 'los-erase'
  | 'place-light';

export type PaintToolMode =
  | 'brush'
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
    };

export type FogTool = 'reveal' | 'hide';

export type WallType = 'wall' | 'door';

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
  version?: number;
}

export interface DraftWall extends Segment {
  pointerId: number;
  type: WallType;
}

export interface Token {
  id: number;
  ownerId?: number | null;
  characterId?: number | null;
  x: number;
  y: number;
  color: string;
  label: string;
  size?: number;
  rotation?: number;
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

export interface LightingState {
  enabled: boolean;
  ambient: AmbientLightLevel;
  visionMode: VisionMode;
}

export interface LosState {
  enabled: boolean;
  peek: boolean;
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
  w?: number;
  h?: number | 'auto';
  tabs?: string[];
  rotatable?: boolean;
  collapsible?: boolean;
  closable?: boolean;
  defaultCollapsed?: boolean;
  storageKey?: string;
  onClose?: () => void;
  resizable?: boolean | 'horizontal';
}

export interface FloatingWindowState {
  x: number;
  y: number;
  w: number;
  h: number | 'auto';
  rotation: number;
  collapsed: boolean;
  activeTab: string | null;
  open: boolean;
}

export interface FloatingWindowInstance {
  win: HTMLElement;
  body: HTMLDivElement;
  tabPanes: Record<string, HTMLDivElement>;
  state: FloatingWindowState;
  render: () => void;
  setOpen: (open: boolean) => void;
  setTabVisible?: (tabName: string, visible: boolean) => void;
}

export interface AccordionSection {
  section: HTMLDivElement;
  body: HTMLDivElement;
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
  lighting?: { enabled: boolean; ambient: AmbientLightLevel };
  lights?: LightSource[];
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
  kind: 'feat' | 'trait' | 'special' | 'gear';
  ruleId?: number | null;
  summary?: string;
  quantity?: number;
  weight?: number;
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
  specialAbilities: Pf1eFeatureEntry[];
  spells: Pf1eSpellEntry[];
  gear: Pf1eFeatureEntry[];
  notes: string;
  ruleToggles?: Partial<Pf1eRuleToggles>;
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

