import { api } from '../api';
import {
  executeAutomationEffects,
  getAutomationRotationRad,
  isAutomationRevealedToPlayers,
  playAutomationSfx,
  setAutomationRotationRad,
  syncAutomationsToServer,
  toggleAutomationRevealedToPlayers,
  triggerAutomationNow,
} from '../automations/automationEngine';
import { draw } from '../renderer';
import {
  activeVfx,
  automationAssets,
  automations,
  grid,
  lights,
  paintObjects,
  runtime,
  tokens,
  walls,
} from '../state';
import type {
  AmbientLightLevel,
  AutomationAsset,
  AutomationAssetKind,
  AutomationAudience,
  AutomationCheckRollMode,
  AutomationEffect,
  AutomationEffectKind,
  AutomationShape,
  AutomationShapeKind,
  AutomationTargetFilter,
  AutomationTriggerType,
  FloatingWindowInstance,
  HandoutItem,
  SceneAutomation,
  SfxPresetKind,
  VfxPresetKind,
} from '../types';
import { createFloatingWindow } from './floatingWindow';

let journalMediaItems: HandoutItem[] = [];

export interface AutomationsPanelController {
  syncUI: () => void;
  refreshAssets: () => Promise<void>;
  setJournalItems: (items: HandoutItem[]) => void;
  openEditorFor: (auto: SceneAutomation) => void;
  createAutomationFromPlacement: (
    shape: AutomationShape,
    templateKey?: string
  ) => SceneAutomation;
}

const CHECK_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'save:ref', label: 'Save: Reflex' },
  { value: 'save:fort', label: 'Save: Fortitude' },
  { value: 'save:will', label: 'Save: Will' },
  { value: 'skill:Perception', label: 'Skill: Perception' },
  { value: 'skill:Disable Device', label: 'Skill: Disable Device' },
  { value: 'skill:Acrobatics', label: 'Skill: Acrobatics' },
  { value: 'skill:Stealth', label: 'Skill: Stealth' },
  { value: 'skill:Knowledge (arcana)', label: 'Skill: Knowledge (arcana)' },
  {
    value: 'skill:Knowledge (dungeoneering)',
    label: 'Skill: Knowledge (dungeoneering)',
  },
  {
    value: 'skill:Knowledge (religion)',
    label: 'Skill: Knowledge (religion)',
  },
  { value: 'skill:Knowledge (nature)', label: 'Skill: Knowledge (nature)' },
  { value: 'skill:Knowledge (planes)', label: 'Skill: Knowledge (planes)' },
  { value: 'skill:Knowledge (local)', label: 'Skill: Knowledge (local)' },
  { value: 'skill:Spellcraft', label: 'Skill: Spellcraft' },
  { value: 'skill:Survival', label: 'Skill: Survival' },
  { value: 'skill:Sense Motive', label: 'Skill: Sense Motive' },
  { value: 'skill:Climb', label: 'Skill: Climb' },
  { value: 'skill:Swim', label: 'Skill: Swim' },
  { value: 'skill:Use Magic Device', label: 'Skill: Use Magic Device' },
  { value: 'skill:Heal', label: 'Skill: Heal' },
  { value: 'skill:Diplomacy', label: 'Skill: Diplomacy' },
  { value: 'skill:Bluff', label: 'Skill: Bluff' },
  { value: 'skill:Intimidate', label: 'Skill: Intimidate' },
  { value: 'skill:Escape Artist', label: 'Skill: Escape Artist' },
  { value: 'ability:str', label: 'Ability: Strength (STR)' },
  { value: 'ability:dex', label: 'Ability: Dexterity (DEX)' },
  { value: 'ability:con', label: 'Ability: Constitution (CON)' },
  { value: 'ability:int', label: 'Ability: Intelligence (INT)' },
  { value: 'ability:wis', label: 'Ability: Wisdom (WIS)' },
  { value: 'ability:cha', label: 'Ability: Charisma (CHA)' },
  { value: 'cmb', label: 'Combat: CMB' },
  { value: 'init', label: 'Combat: Initiative' },
  { value: 'flat', label: 'Flat d20' },
];

interface AutomationTemplatePreset {
  key: string;
  label: string;
  defaultShape: AutomationShapeKind;
  defaultRadiusFt: number;
  build: (id: number, shape: AutomationShape) => SceneAutomation;
}

function makeEffectId(): string {
  return `eff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

const AUTOMATION_TEMPLATES: AutomationTemplatePreset[] = [
  {
    key: 'pit-trap',
    label: 'Pit Trap',
    defaultShape: 'rect',
    defaultRadiusFt: 5,
    build: (id, shape) => ({
      id,
      name: 'Camouflaged Pit Trap',
      enabled: true,
      fired: false,
      firingMode: 'one-shot',
      visibility: 'gm-only',
      color: '#ef4444',
      shape,
      trigger: {
        type: 'touch',
        touchMode: 'enter',
        targetFilter: 'pcs',
        interruptMovement: true,
        check: {
          enabled: true,
          checkType: 'save:ref',
          dc: 15,
          rollMode: 'prompt',
          revealOnSuccess: true,
          disarmOnSuccess: false,
          halfDamageOnSuccess: false,
        },
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'click',
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Leaps clear of the collapsing pit edge!',
        },
      ],
      failEffects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'stone-grind',
        },
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'pit-collapse',
          persistent: true,
          durationMs: 2000,
        },
        {
          id: makeEffectId(),
          kind: 'camera-shake',
          shakeIntensity: 7,
          shakeDurationMs: 350,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Plummets into a 20-ft spiked pit!',
          damageDice: '2d6',
          damageType: 'falling',
          applyDamageToToken: true,
        },
      ],
    }),
  },
  {
    key: 'fireball-trap',
    label: 'Fireball Trap',
    defaultShape: 'circle',
    defaultRadiusFt: 20,
    build: (id, shape) => ({
      id,
      name: 'Fireball Rune Trap',
      enabled: true,
      fired: false,
      firingMode: 'one-shot',
      visibility: 'gm-only',
      color: '#f97316',
      shape,
      trigger: {
        type: 'touch',
        touchMode: 'enter',
        targetFilter: 'pcs',
        interruptMovement: true,
        check: {
          enabled: true,
          checkType: 'save:ref',
          dc: 14,
          rollMode: 'prompt',
          revealOnSuccess: true,
          disarmOnSuccess: false,
          halfDamageOnSuccess: true,
        },
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'explosion',
        },
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'fireball',
          durationMs: 1800,
        },
        {
          id: makeEffectId(),
          kind: 'camera-shake',
          shakeIntensity: 10,
          shakeDurationMs: 420,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Fireball rune detonates! (Reflex save succeeded — half damage)',
          damageDice: '4d6',
          damageType: 'fire',
          applyDamageToToken: true,
        },
      ],
      failEffects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'explosion',
        },
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'fireball',
          durationMs: 1800,
        },
        {
          id: makeEffectId(),
          kind: 'camera-shake',
          shakeIntensity: 12,
          shakeDurationMs: 450,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Caught full-force in the Fireball rune blast!',
          damageDice: '4d6',
          damageType: 'fire',
          applyDamageToToken: true,
        },
      ],
    }),
  },
  {
    key: 'secret-door-spot',
    label: 'Secret Spot',
    defaultShape: 'circle',
    defaultRadiusFt: 15,
    build: (id, shape) => ({
      id,
      name: 'Secret Door Spotter',
      enabled: true,
      fired: false,
      firingMode: 'one-shot',
      visibility: 'gm-only',
      color: '#c084fc',
      shape,
      trigger: {
        type: 'proximity-los',
        proximityFt: 15,
        requireLos: true,
        targetFilter: 'pcs',
        check: {
          enabled: true,
          checkType: 'skill:Perception',
          dc: 15,
          rollMode: 'secret-gm',
          revealOnSuccess: false,
          disarmOnSuccess: true,
        },
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'magic-chime',
        },
        {
          id: makeEffectId(),
          kind: 'reveal-object',
          objectType: 'secret-door',
          objectAction: 'reveal',
          targetObjectId: null,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'You notice a faint draft and hidden seam in the stonework!',
        },
      ],
      failEffects: [],
    }),
  },
  {
    key: 'trapped-door',
    label: 'Door Trap',
    defaultShape: 'attached',
    defaultRadiusFt: 5,
    build: (id, shape) => ({
      id,
      name: 'Locked Scythe Door',
      enabled: true,
      fired: false,
      firingMode: 'repeatable',
      visibility: 'gm-only',
      color: '#38bdf8',
      shape,
      trigger: {
        type: 'door-interact',
        blockDoorOpen: true,
        check: {
          enabled: true,
          checkType: 'skill:Disable Device',
          dc: 18,
          rollMode: 'prompt',
          revealOnSuccess: true,
          disarmOnSuccess: true,
        },
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'click',
        },
        {
          id: makeEffectId(),
          kind: 'reveal-object',
          objectType: 'door',
          objectAction: 'open',
          targetObjectId:
            shape.kind === 'attached' && shape.targetType === 'door'
              ? shape.targetId
              : null,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Lock picked and scythe mechanism disarmed!',
        },
      ],
      failEffects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'blade-slash',
        },
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'dart-volley',
          durationMs: 1100,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'A hidden scythe blade swings from the doorframe!',
          damageDice: '1d8+2',
          damageType: 'slashing',
          applyDamageToToken: true,
        },
      ],
    }),
  },
  {
    key: 'handout',
    label: 'Handout',
    defaultShape: 'point',
    defaultRadiusFt: 5,
    build: (id, shape) => ({
      id,
      name: 'Ancient Journal Handout',
      enabled: true,
      fired: false,
      firingMode: 'one-shot',
      visibility: 'players',
      color: '#facc15',
      shape,
      trigger: {
        type: 'touch',
        touchMode: 'enter',
        targetFilter: 'pcs',
        interruptMovement: false,
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'magic-chime',
        },
        {
          id: makeEffectId(),
          kind: 'handout',
          handoutTitle: 'Torn Journal Page',
          handoutText:
            'Beware the third flagstones beyond the altar — only those bearing the sunrod may pass unharmed.',
          audience: 'all',
        },
      ],
      failEffects: [],
    }),
  },
  {
    key: 'codex-lore',
    label: 'Codex Entry',
    defaultShape: 'point',
    defaultRadiusFt: 5,
    build: (id, shape) => ({
      id,
      name: 'Arcane Inscription (Codex)',
      enabled: true,
      fired: false,
      firingMode: 'repeatable',
      visibility: 'players',
      color: '#34d399',
      shape,
      trigger: {
        type: 'action-check',
        check: {
          enabled: true,
          checkType: 'skill:Knowledge (arcana)',
          dc: 12,
          rollMode: 'prompt',
        },
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'magic-chime',
        },
        {
          id: makeEffectId(),
          kind: 'codex',
          codexQuery: 'magic',
          audience: 'all',
        },
      ],
      failEffects: [
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'The ancient runes remain indecipherable.',
        },
      ],
    }),
  },
  {
    key: 'turn-hazard',
    label: 'Turn Hazard',
    defaultShape: 'circle',
    defaultRadiusFt: 10,
    build: (id, shape) => ({
      id,
      name: 'Noxious Acid Vapor',
      enabled: true,
      fired: false,
      firingMode: 'per-turn',
      visibility: 'players',
      color: '#22c55e',
      shape,
      trigger: {
        type: 'combat-turn',
        turnTiming: 'turn-start',
        targetFilter: 'all',
        check: {
          enabled: true,
          checkType: 'save:fort',
          dc: 13,
          rollMode: 'public-auto',
          halfDamageOnSuccess: true,
        },
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'poison-cloud',
          durationMs: 1600,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Acid fumes sear lungs! (Fortitude save halved damage)',
          damageDice: '1d6',
          damageType: 'acid',
          applyDamageToToken: true,
        },
      ],
      failEffects: [
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'poison-cloud',
          durationMs: 1600,
        },
        {
          id: makeEffectId(),
          kind: 'chat-damage',
          chatMessage: 'Chokes on caustic acid vapor!',
          damageDice: '1d6',
          damageType: 'acid',
          applyDamageToToken: true,
        },
      ],
    }),
  },
  {
    key: 'custom',
    label: '+ Custom',
    defaultShape: 'rect',
    defaultRadiusFt: 10,
    build: (id, shape) => ({
      id,
      name: `Automation #${automations.length + 1}`,
      enabled: true,
      fired: false,
      firingMode: 'one-shot',
      visibility: 'gm-only',
      color: '#f59e0b',
      shape,
      trigger: {
        type: 'touch',
        touchMode: 'enter',
        targetFilter: 'pcs',
        interruptMovement: true,
      },
      effects: [
        {
          id: makeEffectId(),
          kind: 'sfx',
          sfxPreset: 'click',
        },
        {
          id: makeEffectId(),
          kind: 'vfx',
          vfxPreset: 'magic-rune',
          durationMs: 1800,
        },
      ],
      failEffects: [],
    }),
  },
];

let editorWin: FloatingWindowInstance | null = null;
let editingAutomationId: number | null = null;
let editingAutomationRef: SceneAutomation | null = null;

export function populateAutomationsPanel(
  body: HTMLElement,
  callbacks: {
    onStartPlaceAutomation: () => void;
    onSelectionChanged?: () => void;
  }
): AutomationsPanelController {
  body.textContent = '';

  let selectedShapeKind: AutomationShapeKind = 'rect';
  let selectedRadiusFt = 10;

  // 1. Placement Shape Row
  const shapeHeader = document.createElement('div');
  shapeHeader.className = 'panel-row';
  shapeHeader.style.marginBottom = '4px';
  const shapeLbl = document.createElement('span');
  shapeLbl.className = 'panel-label';
  shapeLbl.textContent = 'Region Shape';
  const radiusVal = document.createElement('span');
  radiusVal.style.fontSize = '11px';
  radiusVal.style.color = 'var(--text-muted)';
  radiusVal.textContent = `Radius: ${selectedRadiusFt} ft`;
  shapeHeader.append(shapeLbl, radiusVal);

  const shapeGrid = document.createElement('div');
  shapeGrid.style.display = 'grid';
  shapeGrid.style.gridTemplateColumns = 'repeat(3, 1fr)';
  shapeGrid.style.gap = '4px';
  shapeGrid.style.marginBottom = '6px';

  const shapeBtns = new Map<AutomationShapeKind, HTMLButtonElement>();
  const shapeDefs: Array<{ kind: AutomationShapeKind; label: string; tip: string }> = [
    { kind: 'point', label: 'Point', tip: 'Single square / pin on map' },
    { kind: 'rect', label: 'Area Box', tip: 'Drag rectangular grid zone' },
    { kind: 'circle', label: 'Circle', tip: 'Circular radius emanation' },
    { kind: 'cone', label: 'Cone', tip: 'PF1e 90° directional cone' },
    { kind: 'line', label: 'Line', tip: 'Directional beam / tripwire line' },
    { kind: 'attached', label: 'Attach', tip: 'Click a Door, Token, or Light' },
  ];

  for (const sd of shapeDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-btn';
    btn.textContent = sd.label;
    btn.title = sd.tip;
    btn.addEventListener('click', () => {
      selectedShapeKind = sd.kind;
      if (runtime.pendingAutomationDraft) {
        runtime.pendingAutomationDraft.shapeKind = sd.kind;
      }
      syncUI();
    });
    shapeBtns.set(sd.kind, btn);
    shapeGrid.appendChild(btn);
  }

  const radiusSlider = document.createElement('input');
  radiusSlider.type = 'range';
  radiusSlider.min = '5';
  radiusSlider.max = '60';
  radiusSlider.step = '5';
  radiusSlider.value = String(selectedRadiusFt);
  radiusSlider.className = 'paint-slider';
  radiusSlider.style.marginBottom = '6px';
  radiusSlider.addEventListener('input', () => {
    selectedRadiusFt = Number(radiusSlider.value) || 10;
    radiusVal.textContent = `Radius: ${selectedRadiusFt} ft`;
    if (runtime.pendingAutomationDraft) {
      runtime.pendingAutomationDraft.radiusFt = selectedRadiusFt;
    }
  });

  // 2. Preset Templates Grid (click to place on map)
  const tplLabel = document.createElement('div');
  tplLabel.className = 'panel-label';
  tplLabel.style.marginBottom = '4px';
  tplLabel.textContent = 'Place Automation (Presets)';

  const tplGrid = document.createElement('div');
  tplGrid.style.display = 'grid';
  tplGrid.style.gridTemplateColumns = 'repeat(2, 1fr)';
  tplGrid.style.gap = '4px';
  tplGrid.style.marginBottom = '8px';

  const tplBtns = new Map<string, HTMLButtonElement>();
  for (const tpl of AUTOMATION_TEMPLATES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-btn';
    btn.textContent = tpl.label;
    btn.addEventListener('click', () => {
      selectedShapeKind = tpl.defaultShape;
      selectedRadiusFt = tpl.defaultRadiusFt;
      radiusSlider.value = String(selectedRadiusFt);
      radiusVal.textContent = `Radius: ${selectedRadiusFt} ft`;
      runtime.pendingAutomationDraft = {
        shapeKind: selectedShapeKind,
        startWorld: null,
        currentWorld: null,
        radiusFt: selectedRadiusFt,
        widthFt: 5,
        templateKey: tpl.key,
      };
      callbacks.onStartPlaceAutomation();
      syncUI();
    });
    tplBtns.set(tpl.key, btn);
    tplGrid.appendChild(btn);
  }

  // 3. Bulk All On / All Off / Reset All row
  const bulkRow = document.createElement('div');
  bulkRow.className = 'panel-row';
  bulkRow.style.gap = '4px';
  bulkRow.style.marginBottom = '6px';

  const allOnBtn = document.createElement('button');
  allOnBtn.type = 'button';
  allOnBtn.className = 'mini-btn';
  allOnBtn.style.flex = '1';
  allOnBtn.textContent = 'All On';
  allOnBtn.title = 'Turn all automations On';
  allOnBtn.addEventListener('click', () => {
    for (const a of automations) a.enabled = true;
    syncAutomationsToServer();
    syncUI();
  });

  const allOffBtn = document.createElement('button');
  allOffBtn.type = 'button';
  allOffBtn.className = 'mini-btn';
  allOffBtn.style.flex = '1';
  allOffBtn.textContent = 'All Off';
  allOffBtn.title = 'Turn all automations Off';
  allOffBtn.addEventListener('click', () => {
    for (const a of automations) a.enabled = false;
    syncAutomationsToServer();
    syncUI();
  });

  const resetAllBtn = document.createElement('button');
  resetAllBtn.type = 'button';
  resetAllBtn.className = 'mini-btn';
  resetAllBtn.style.flex = '1';
  resetAllBtn.textContent = 'Reset All';
  resetAllBtn.title = 'Re-arm all fired one-shot automations and clear persistent VFX';
  resetAllBtn.addEventListener('click', () => {
    for (const a of automations) {
      a.fired = false;
      a.disarmed = false;
      a.spotted = false;
      a.enabled = true;
    }
    activeVfx.length = 0;
    syncAutomationsToServer();
    syncUI();
  });

  bulkRow.append(allOnBtn, allOffBtn, resetAllBtn);

  const divider = document.createElement('hr');
  divider.className = 'paint-divider';
  divider.style.margin = '4px 0 6px 0';

  // 4. Scene Automations List (with individual On/Off, Fire, Reset, Edit, Delete)
  const listEl = document.createElement('div');
  listEl.className = 'vtt-list';

  // 5. Automation Content Upload (Local Disk) & URL Load Interface
  const mediaDivider = document.createElement('hr');
  mediaDivider.className = 'paint-divider';
  mediaDivider.style.margin = '6px 0';

  const mediaHeaderRow = document.createElement('div');
  mediaHeaderRow.className = 'panel-row';
  mediaHeaderRow.style.justifyContent = 'space-between';
  mediaHeaderRow.style.alignItems = 'center';
  mediaHeaderRow.style.marginBottom = '4px';

  const mediaHeaderLbl = document.createElement('span');
  mediaHeaderLbl.className = 'panel-label';
  mediaHeaderLbl.textContent = 'Custom VFX / SFX Media';

  const mediaToggleListBtn = document.createElement('button');
  mediaToggleListBtn.type = 'button';
  mediaToggleListBtn.className = 'mini-btn mini-btn-xs';
  mediaToggleListBtn.textContent = 'Library (0)';
  mediaToggleListBtn.title = 'Show or hide uploaded automation assets';

  mediaHeaderRow.append(mediaHeaderLbl, mediaToggleListBtn);

  const mediaUploadRow = document.createElement('div');
  mediaUploadRow.className = 'panel-row';
  mediaUploadRow.style.gap = '6px';
  mediaUploadRow.style.marginBottom = '6px';

  const uploadLocalAssetBtn = document.createElement('button');
  uploadLocalAssetBtn.type = 'button';
  uploadLocalAssetBtn.className = 'mini-btn';
  uploadLocalAssetBtn.style.flex = '1';
  uploadLocalAssetBtn.textContent = '⬆ Upload Local';
  uploadLocalAssetBtn.title =
    'Upload local VFX video/image (.webm, .mp4, .gif, .png, .webp) or SFX audio (.mp3, .wav, .ogg)';

  const assetFileInput = document.createElement('input');
  assetFileInput.type = 'file';
  assetFileInput.multiple = true;
  assetFileInput.style.display = 'none';
  assetFileInput.accept =
    'image/*,video/*,audio/*,.webm,.mp4,.m4v,.gif,.png,.jpg,.jpeg,.webp,.svg,.mp3,.wav,.ogg,.m4a,.flac';

  const assetKindSel = document.createElement('select');
  assetKindSel.className = 'vtt-select';
  assetKindSel.style.width = '106px';
  assetKindSel.title = 'Category for uploaded file or URL (Auto-detects from file type)';
  assetKindSel.innerHTML = `
    <option value="auto">Auto (VFX/SFX)</option>
    <option value="vfx">VFX (Visual)</option>
    <option value="sfx">SFX (Sound)</option>
  `;

  mediaUploadRow.append(uploadLocalAssetBtn, assetFileInput, assetKindSel);

  const mediaUrlNameRow = document.createElement('div');
  mediaUrlNameRow.className = 'panel-row';
  mediaUrlNameRow.style.gap = '6px';
  mediaUrlNameRow.style.marginBottom = '4px';

  const assetNameInput = document.createElement('input');
  assetNameInput.type = 'text';
  assetNameInput.className = 'vtt-input';
  assetNameInput.style.flex = '1';
  assetNameInput.style.minWidth = '0';
  assetNameInput.placeholder = 'Optional label (e.g. Dragon Breath)...';

  mediaUrlNameRow.appendChild(assetNameInput);

  const mediaUrlRow = document.createElement('div');
  mediaUrlRow.className = 'panel-row';
  mediaUrlRow.style.gap = '6px';

  const assetUrlInput = document.createElement('input');
  assetUrlInput.type = 'url';
  assetUrlInput.className = 'vtt-input';
  assetUrlInput.style.flex = '1';
  assetUrlInput.style.minWidth = '0';
  assetUrlInput.placeholder = 'Paste VFX / SFX URL...';

  const assetUrlLoadBtn = document.createElement('button');
  assetUrlLoadBtn.type = 'button';
  assetUrlLoadBtn.className = 'mini-btn';
  assetUrlLoadBtn.textContent = 'Load URL';

  mediaUrlRow.append(assetUrlInput, assetUrlLoadBtn);

  const mediaStatusEl = document.createElement('div');
  mediaStatusEl.style.fontSize = '11px';
  mediaStatusEl.style.color = 'var(--text-muted)';
  mediaStatusEl.style.marginTop = '4px';
  mediaStatusEl.style.display = 'none';

  const assetsDrawerEl = document.createElement('div');
  assetsDrawerEl.className = 'vtt-list';
  assetsDrawerEl.style.display = 'none';
  assetsDrawerEl.style.maxHeight = '140px';
  assetsDrawerEl.style.overflowY = 'auto';
  assetsDrawerEl.style.marginTop = '6px';

  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  function showAssetStatus(msg: string, isError = false): void {
    clearTimeout(statusTimer);
    mediaStatusEl.textContent = msg;
    mediaStatusEl.style.color = isError ? '#f87171' : 'var(--text-muted)';
    mediaStatusEl.style.display = msg ? 'block' : 'none';
    if (msg && !isError) {
      statusTimer = setTimeout(() => {
        if (mediaStatusEl.textContent === msg) {
          mediaStatusEl.style.display = 'none';
        }
      }, 3500);
    }
  }

  mediaToggleListBtn.addEventListener('click', () => {
    const opening = assetsDrawerEl.style.display === 'none';
    assetsDrawerEl.style.display = opening ? 'flex' : 'none';
    mediaToggleListBtn.classList.toggle('active', opening);
    if (opening) {
      void refreshAssets();
    }
  });

  uploadLocalAssetBtn.addEventListener('click', () => assetFileInput.click());

  async function handleLocalFilesUpload(fileList: FileList | File[]): Promise<void> {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const explicitKind =
      assetKindSel.value === 'vfx' || assetKindSel.value === 'sfx'
        ? (assetKindSel.value as AutomationAssetKind)
        : undefined;
    const customName = assetNameInput.value.trim();
    showAssetStatus(
      `Uploading ${files.length} asset${files.length > 1 ? 's' : ''}...`
    );
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const nameForThis =
          customName && files.length === 1
            ? customName
            : customName
            ? `${customName} ${i + 1}`
            : undefined;
        await api.uploadAutomationAsset(f, {
          name: nameForThis,
          kind: explicitKind,
        });
      }
      assetNameInput.value = '';
      showAssetStatus(
        `Uploaded ${files.length} asset${files.length > 1 ? 's' : ''} — available in dropdowns.`
      );
      await refreshAssets();
    } catch (err) {
      showAssetStatus(
        err instanceof Error ? err.message : 'Upload failed',
        true
      );
    }
  }

  assetFileInput.addEventListener('change', () => {
    if (assetFileInput.files && assetFileInput.files.length > 0) {
      void handleLocalFilesUpload(assetFileInput.files);
      assetFileInput.value = '';
    }
  });

  async function handleUrlAssetLoad(): Promise<void> {
    const url = assetUrlInput.value.trim();
    if (!url) return;
    const explicitKind =
      assetKindSel.value === 'vfx' || assetKindSel.value === 'sfx'
        ? (assetKindSel.value as AutomationAssetKind)
        : undefined;
    const customName = assetNameInput.value.trim() || undefined;
    showAssetStatus('Loading asset from URL...');
    try {
      const { asset } = await api.createAutomationAssetFromUrl({
        url,
        name: customName,
        kind: explicitKind,
        downloadToServer: true,
      });
      assetUrlInput.value = '';
      assetNameInput.value = '';
      showAssetStatus(`Loaded "${asset.name}" (${asset.kind.toUpperCase()})`);
      await refreshAssets();
    } catch (err) {
      showAssetStatus(
        err instanceof Error ? err.message : 'Failed to load URL',
        true
      );
    }
  }

  assetUrlLoadBtn.addEventListener('click', () => void handleUrlAssetLoad());
  assetUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleUrlAssetLoad();
    }
  });

  function renderAssetsDrawer(): void {
    mediaToggleListBtn.textContent = `Library (${automationAssets.length})`;
    assetsDrawerEl.textContent = '';
    if (automationAssets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vtt-status-text';
      empty.textContent = 'No custom VFX or SFX uploaded yet.';
      assetsDrawerEl.appendChild(empty);
      return;
    }

    for (const asset of automationAssets) {
      const row = document.createElement('div');
      row.className = 'vtt-list-item';

      const left = document.createElement('div');
      left.className = 'panel-row';
      left.style.flex = '1';
      left.style.minWidth = '0';
      left.style.gap = '6px';

      const kindBadge = document.createElement('span');
      kindBadge.className = 'vtt-badge';
      kindBadge.style.fontSize = '10px';
      kindBadge.style.padding = '1px 5px';
      kindBadge.textContent = asset.kind.toUpperCase();

      const lbl = document.createElement('span');
      lbl.className = 'u-truncate';
      lbl.textContent = asset.name;
      lbl.title = `${asset.name} (${asset.kind.toUpperCase()})`;

      left.append(kindBadge, lbl);

      const actions = document.createElement('div');
      actions.className = 'panel-row';
      actions.style.gap = '3px';
      actions.style.flexShrink = '0';

      if (asset.kind === 'sfx') {
        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'mini-btn';
        playBtn.textContent = '▶';
        playBtn.title = 'Preview sound';
        playBtn.addEventListener('click', () => {
          playAutomationSfx('custom-url', asset.url, 0.75);
        });
        actions.appendChild(playBtn);
      }

      const kindBtn = document.createElement('button');
      kindBtn.type = 'button';
      kindBtn.className = 'mini-btn';
      kindBtn.textContent = asset.kind === 'vfx' ? '→SFX' : '→VFX';
      kindBtn.title = 'Switch asset between VFX and SFX dropdowns';
      kindBtn.addEventListener('click', async () => {
        const nextKind: AutomationAssetKind =
          asset.kind === 'vfx' ? 'sfx' : 'vfx';
        await api
          .updateAutomationAsset(asset.id, { kind: nextKind })
          .catch(() => {});
        await refreshAssets();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'X';
      delBtn.title = 'Delete uploaded asset';
      delBtn.addEventListener('click', async () => {
        await api.deleteAutomationAsset(asset.id).catch(() => {});
        await refreshAssets();
      });

      actions.append(kindBtn, delBtn);
      row.append(left, actions);
      assetsDrawerEl.appendChild(row);
    }
  }

  async function refreshAssets(): Promise<void> {
    if (!runtime.currentUser) return;
    try {
      const [{ assets }, handoutsRes] = await Promise.all([
        api.listAutomationAssets(),
        api.listHandouts().catch(() => ({ handouts: journalMediaItems })),
      ]);
      automationAssets.length = 0;
      automationAssets.push(...assets);
      journalMediaItems = handoutsRes.handouts;
      renderAssetsDrawer();
      refreshOpenEditorIfAny();
    } catch {
      // ignore if offline or unauthenticated
    }
  }

  function setJournalItems(items: HandoutItem[]): void {
    journalMediaItems = items;
    refreshOpenEditorIfAny();
  }

  body.append(
    shapeHeader,
    shapeGrid,
    radiusSlider,
    tplLabel,
    tplGrid,
    bulkRow,
    divider,
    listEl,
    mediaDivider,
    mediaHeaderRow,
    mediaUploadRow,
    mediaUrlNameRow,
    mediaUrlRow,
    mediaStatusEl,
    assetsDrawerEl
  );

  function createAutomationFromPlacement(
    shape: AutomationShape,
    templateKey?: string
  ): SceneAutomation {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const tpl =
      AUTOMATION_TEMPLATES.find((t) => t.key === templateKey) ??
      AUTOMATION_TEMPLATES[AUTOMATION_TEMPLATES.length - 1];
    const created = tpl.build(id, shape);
    if (
      shape.kind === 'attached' &&
      shape.targetType === 'door' &&
      created.trigger.type === 'door-interact'
    ) {
      created.trigger.doorId = shape.targetId;
    }
    automations.push(created);
    runtime.selectedAutomationId = created.id;
    syncAutomationsToServer();
    syncUI();
    openEditorFor(created);
    return created;
  }

  function formatTriggerShort(a: SceneAutomation): string {
    switch (a.trigger.type) {
      case 'manual':
        return 'Manual';
      case 'touch':
        return 'Touch';
      case 'action-check':
        return 'Action';
      case 'proximity-los':
        return `LoS ${a.trigger.proximityFt ?? 15}ft`;
      case 'door-interact':
        return 'Door';
      case 'combat-turn':
        return 'Turn';
      case 'chained':
        return 'Chain';
    }
  }

  function syncUI(): void {
    for (const [kind, btn] of shapeBtns) {
      btn.classList.toggle('active', kind === selectedShapeKind);
    }
    for (const [key, btn] of tplBtns) {
      btn.classList.toggle(
        'active',
        runtime.activeTool === 'place-automation' &&
          runtime.pendingAutomationDraft?.templateKey === key
      );
    }

    listEl.textContent = '';
    if (automations.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vtt-status-text';
      empty.textContent = 'No automations on this scene yet.';
      listEl.appendChild(empty);
      return;
    }

    for (const a of automations) {
      const item = document.createElement('div');
      item.className = 'vtt-list-item';
      if (a.id === runtime.selectedAutomationId) {
        item.classList.add('active');
      }

      const left = document.createElement('div');
      left.className = 'panel-row';
      left.style.flex = '1';
      left.style.minWidth = '0';
      left.style.gap = '6px';
      left.style.cursor = 'pointer';
      left.addEventListener('click', () => {
        runtime.selectedAutomationId = a.id;
        runtime.selectedTokenId = null;
        runtime.selectedLightId = null;
        runtime.selectedWallId = null;
        runtime.selectedPaintObjectId = null;
        callbacks.onSelectionChanged?.();
        syncUI();
        draw();
      });

      const dot = document.createElement('span');
      dot.style.width = '10px';
      dot.style.height = '10px';
      dot.style.borderRadius = '50%';
      dot.style.flexShrink = '0';
      dot.style.background = a.enabled ? a.color : '#475569';

      const nameEl = document.createElement('span');
      nameEl.className = 'u-truncate';
      const statusTags: string[] = [];
      if (a.disarmed) statusTags.push('Disarmed');
      if (a.firingMode === 'one-shot' && a.fired) statusTags.push('Fired');
      const statusSuffix =
        statusTags.length > 0 ? ` [${statusTags.join(', ')}]` : '';
      nameEl.textContent = `${a.name} (${formatTriggerShort(a)})${statusSuffix}`;
      nameEl.title = nameEl.textContent;

      left.append(dot, nameEl);

      const actions = document.createElement('div');
      actions.className = 'panel-row';
      actions.style.gap = '3px';
      actions.style.flexShrink = '0';

      // Individual On / Off toggle
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'mini-btn';
      toggleBtn.textContent = a.enabled ? 'On' : 'Off';
      toggleBtn.title = 'Turn this automation On or Off';
      toggleBtn.classList.toggle('active', a.enabled);
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        a.enabled = !a.enabled;
        syncAutomationsToServer();
        callbacks.onSelectionChanged?.();
        syncUI();
      });

      // Armed / Disarmed toggle button
      const disarmBtn = document.createElement('button');
      disarmBtn.type = 'button';
      disarmBtn.className = 'mini-btn';
      disarmBtn.textContent = a.disarmed ? 'Disarmed' : 'Armed';
      disarmBtn.title = a.disarmed
        ? 'Trap is disarmed (click to re-arm)'
        : 'Set trap as disarmed';
      disarmBtn.classList.toggle('active', !a.disarmed);
      disarmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        a.disarmed = !a.disarmed;
        syncAutomationsToServer();
        callbacks.onSelectionChanged?.();
        syncUI();
      });

      // Reveal / Hide trap area to players button
      const isRev = isAutomationRevealedToPlayers(a);
      const revealBtn = document.createElement('button');
      revealBtn.type = 'button';
      revealBtn.className = 'mini-btn';
      revealBtn.textContent = isRev ? 'Shown' : 'Reveal';
      revealBtn.title = isRev
        ? 'Trap area is visible to players (click to hide)'
        : 'Reveal trap area to players on the battlemap';
      revealBtn.classList.toggle('active', isRev);
      revealBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAutomationRevealedToPlayers(a);
        callbacks.onSelectionChanged?.();
        syncUI();
      });

      // Manual Fire button
      const fireBtn = document.createElement('button');
      fireBtn.type = 'button';
      fireBtn.className = 'mini-btn';
      fireBtn.textContent = '▶';
      fireBtn.title = 'Fire automation now';
      fireBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const selTok =
          runtime.selectedTokenId !== null
            ? tokens.find((t) => t.id === runtime.selectedTokenId) ?? null
            : null;
        triggerAutomationNow(a, selTok);
        syncUI();
      });

      // Reset button (re-arms fired one-shot & removes its persistent VFX)
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'mini-btn';
      resetBtn.textContent = '↺';
      resetBtn.title = 'Reset fired status and clear persistent VFX';
      resetBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        a.fired = false;
        a.disarmed = false;
        a.spotted = false;
        a.enabled = true;
        for (let i = activeVfx.length - 1; i >= 0; i--) {
          if (activeVfx[i].automationId === a.id) {
            activeVfx.splice(i, 1);
          }
        }
        syncAutomationsToServer();
        syncUI();
      });

      // Edit button
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        runtime.selectedAutomationId = a.id;
        openEditorFor(a);
        syncUI();
        draw();
      });

      // Delete button
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-x';
      delBtn.textContent = 'X';
      delBtn.title = 'Delete automation';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = automations.indexOf(a);
        if (idx !== -1) automations.splice(idx, 1);
        for (let i = activeVfx.length - 1; i >= 0; i--) {
          if (activeVfx[i].automationId === a.id) {
            activeVfx.splice(i, 1);
          }
        }
        if (runtime.selectedAutomationId === a.id) {
          runtime.selectedAutomationId = null;
        }
        if (editingAutomationId === a.id && editorWin) {
          editorWin.setOpen(false);
        }
        syncAutomationsToServer();
        callbacks.onSelectionChanged?.();
        syncUI();
      });

      actions.append(
        toggleBtn,
        disarmBtn,
        revealBtn,
        fireBtn,
        resetBtn,
        editBtn,
        delBtn
      );
      item.append(left, actions);
      listEl.appendChild(item);
    }

    if (editingAutomationId !== null && editorWin?.state.open) {
      const current = automations.find((a) => a.id === editingAutomationId);
      if (!current) {
        editingAutomationRef = null;
        editorWin.setOpen(false);
      } else if (current !== editingAutomationRef) {
        refreshOpenEditorIfAny();
      }
    }
  }

  function bindEditorToAutomation(target: SceneAutomation): void {
    if (!editorWin) return;
    editingAutomationId = target.id;
    editingAutomationRef = target;
    const titleEl = editorWin.win.querySelector(
      '.floating-win-title'
    ) as HTMLElement;
    if (titleEl) {
      titleEl.textContent = `⚡ ${target.name}`;
    }

    renderEditorContents(editorWin.body, target, () => {
      const idx = automations.findIndex((a) => a.id === target.id);
      if (idx !== -1 && automations[idx] !== target) {
        automations[idx] = target;
      }
      editingAutomationRef = target;
      if (titleEl) titleEl.textContent = `⚡ ${target.name}`;
      syncAutomationsToServer();
      callbacks.onSelectionChanged?.();
      syncUI();
    });
  }

  function openEditorFor(auto: SceneAutomation): void {
    const live = automations.find((a) => a.id === auto.id) ?? auto;
    editingAutomationId = live.id;
    if (!editorWin) {
      editorWin = createFloatingWindow({
        title: `⚡ Edit Automation`,
        x: Math.max(60, Math.round((window.innerWidth - 520) / 2)),
        y: Math.max(50, Math.round((window.innerHeight - 560) / 2)),
        w: 520,
        h: 540,
        closable: true,
        collapsible: true,
        resizable: true,
        rotatable: false,
        defaultCollapsed: false,
        storageKey: 'automation-editor',
      });
    }

    bindEditorToAutomation(live);

    editorWin.setOpen(true);
    editorWin.render();
  }

  function refreshOpenEditorIfAny(): void {
    if (editingAutomationId !== null && editorWin?.state.open) {
      const current = automations.find((a) => a.id === editingAutomationId);
      if (current) {
        bindEditorToAutomation(current);
      }
    }
  }

  syncUI();
  renderAssetsDrawer();
  return {
    syncUI,
    refreshAssets,
    setJournalItems,
    openEditorFor,
    createAutomationFromPlacement,
  };
}

function renderEditorContents(
  container: HTMLElement,
  auto: SceneAutomation,
  onChanged: () => void
): void {
  container.textContent = '';
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.gap = '10px';
  container.style.overflowY = 'auto';
  container.style.paddingRight = '4px';

  // --- Section 1: General Settings & On/Off ---
  const genCard = document.createElement('div');
  genCard.className = 'lobby-subcard';
  genCard.style.padding = '8px';
  genCard.style.display = 'flex';
  genCard.style.flexDirection = 'column';
  genCard.style.gap = '6px';

  const row1 = document.createElement('div');
  row1.className = 'panel-row';
  row1.style.gap = '6px';

  const nameIn = document.createElement('input');
  nameIn.type = 'text';
  nameIn.className = 'vtt-input';
  nameIn.style.flex = '1';
  nameIn.value = auto.name;
  nameIn.placeholder = 'Automation Name';
  let nameSyncTimer: ReturnType<typeof setTimeout> | null = null;
  nameIn.addEventListener('input', () => {
    auto.name = nameIn.value.trim() || 'Automation';
    if (nameSyncTimer) clearTimeout(nameSyncTimer);
    nameSyncTimer = setTimeout(() => {
      nameSyncTimer = null;
      onChanged();
    }, 250);
  });
  nameIn.addEventListener('change', () => {
    if (nameSyncTimer) {
      clearTimeout(nameSyncTimer);
      nameSyncTimer = null;
    }
    auto.name = nameIn.value.trim() || 'Automation';
    onChanged();
  });

  const onOffBtn = document.createElement('button');
  onOffBtn.type = 'button';
  onOffBtn.className = 'mini-btn';
  const syncOnOffBtn = () => {
    onOffBtn.textContent = auto.enabled ? 'Enabled: On' : 'Enabled: Off';
    onOffBtn.classList.toggle('active', auto.enabled);
  };
  syncOnOffBtn();
  onOffBtn.addEventListener('click', () => {
    auto.enabled = !auto.enabled;
    syncOnOffBtn();
    onChanged();
  });

  const colorIn = document.createElement('input');
  colorIn.type = 'color';
  colorIn.value = /^#[0-9a-fA-F]{6}$/.test(auto.color) ? auto.color : '#f59e0b';
  colorIn.style.width = '30px';
  colorIn.style.height = '28px';
  colorIn.style.border = 'none';
  colorIn.style.background = 'transparent';
  colorIn.style.cursor = 'pointer';
  colorIn.title = 'Zone marker color';
  colorIn.addEventListener('input', () => {
    auto.color = colorIn.value;
    onChanged();
  });

  const disarmStateBtn = document.createElement('button');
  disarmStateBtn.type = 'button';
  disarmStateBtn.className = 'mini-btn';
  const syncDisarmStateBtn = () => {
    disarmStateBtn.textContent = auto.disarmed ? 'Disarmed' : 'Armed';
    disarmStateBtn.classList.toggle('active', !auto.disarmed);
  };
  syncDisarmStateBtn();
  disarmStateBtn.addEventListener('click', () => {
    auto.disarmed = !auto.disarmed;
    syncDisarmStateBtn();
    onChanged();
  });

  row1.append(nameIn, onOffBtn, disarmStateBtn, colorIn);

  const row2 = document.createElement('div');
  row2.style.display = 'grid';
  row2.style.gridTemplateColumns = '1fr 1fr 1fr';
  row2.style.gap = '6px';

  const modeSelect = document.createElement('select');
  modeSelect.className = 'vtt-select';
  modeSelect.title = 'Firing Mode';
  modeSelect.innerHTML = `
    <option value="one-shot">One-Shot</option>
    <option value="per-turn">Once / Turn</option>
    <option value="repeatable">Repeatable</option>
  `;
  modeSelect.value = auto.firingMode;
  modeSelect.addEventListener('change', () => {
    auto.firingMode = modeSelect.value as SceneAutomation['firingMode'];
    auto.fired = false;
    onChanged();
  });

  const visSelect = document.createElement('select');
  visSelect.className = 'vtt-select';
  visSelect.title = 'Player Visibility';
  visSelect.innerHTML = `
    <option value="gm-only">GM Only (Hidden)</option>
    <option value="spotted">Visible When Spotted</option>
    <option value="players">Always Visible</option>
  `;
  visSelect.value = auto.visibility;
  visSelect.addEventListener('change', () => {
    auto.visibility = visSelect.value as SceneAutomation['visibility'];
    onChanged();
  });

  const testFireBtn = document.createElement('button');
  testFireBtn.type = 'button';
  testFireBtn.className = 'mini-btn';
  testFireBtn.textContent = '▶ Test Fire';
  testFireBtn.addEventListener('click', () => {
    const selTok =
      runtime.selectedTokenId !== null
        ? tokens.find((t) => t.id === runtime.selectedTokenId) ?? null
        : null;
    triggerAutomationNow(auto, selTok);
    onChanged();
  });

  row2.append(modeSelect, visSelect, testFireBtn);
  genCard.append(row1, row2);

  // Rotation row (0°..360° slider + quick 45° buttons)
  const rotRow = document.createElement('div');
  rotRow.className = 'panel-row';
  rotRow.style.gap = '6px';

  const getDeg = () => {
    const rad = getAutomationRotationRad(auto.shape);
    const deg = Math.round((rad * 180) / Math.PI);
    return ((deg % 360) + 360) % 360;
  };

  const rotLbl = document.createElement('span');
  rotLbl.className = 'panel-label';
  rotLbl.style.minWidth = '88px';
  rotLbl.textContent = `Rotation (${getDeg()}°)`;

  const rotSlider = document.createElement('input');
  rotSlider.type = 'range';
  rotSlider.min = '0';
  rotSlider.max = '360';
  rotSlider.step = '5';
  rotSlider.className = 'paint-slider';
  rotSlider.style.flex = '1';
  rotSlider.value = String(getDeg());
  rotSlider.addEventListener('input', () => {
    const deg = Number(rotSlider.value) || 0;
    setAutomationRotationRad(auto.shape, (deg * Math.PI) / 180);
    rotLbl.textContent = `Rotation (${deg}°)`;
    onChanged();
  });

  const rotMinusBtn = document.createElement('button');
  rotMinusBtn.type = 'button';
  rotMinusBtn.className = 'mini-btn';
  rotMinusBtn.textContent = '↺ 45°';
  rotMinusBtn.addEventListener('click', () => {
    const nextDeg = (((getDeg() - 45) % 360) + 360) % 360;
    rotSlider.value = String(nextDeg);
    setAutomationRotationRad(auto.shape, (nextDeg * Math.PI) / 180);
    rotLbl.textContent = `Rotation (${nextDeg}°)`;
    onChanged();
  });

  const rotPlusBtn = document.createElement('button');
  rotPlusBtn.type = 'button';
  rotPlusBtn.className = 'mini-btn';
  rotPlusBtn.textContent = '↻ 45°';
  rotPlusBtn.addEventListener('click', () => {
    const nextDeg = (getDeg() + 45) % 360;
    rotSlider.value = String(nextDeg);
    setAutomationRotationRad(auto.shape, (nextDeg * Math.PI) / 180);
    rotLbl.textContent = `Rotation (${nextDeg}°)`;
    onChanged();
  });

  rotRow.append(rotLbl, rotSlider, rotMinusBtn, rotPlusBtn);
  genCard.appendChild(rotRow);

  // Shape Radius adjustment if circle / cone / attached / line
  if (
    auto.shape.kind === 'circle' ||
    auto.shape.kind === 'cone' ||
    auto.shape.kind === 'attached'
  ) {
    const shapeShape = auto.shape;
    const radRow = document.createElement('div');
    radRow.className = 'panel-row';
    radRow.style.gap = '8px';
    const rLbl = document.createElement('span');
    rLbl.className = 'panel-label';
    rLbl.textContent = `Shape Radius (${shapeShape.radiusFt} ft)`;
    const rIn = document.createElement('input');
    rIn.type = 'range';
    rIn.min = '5';
    rIn.max = '120';
    rIn.step = '5';
    rIn.className = 'paint-slider';
    rIn.style.flex = '1';
    rIn.value = String(shapeShape.radiusFt || 10);
    rIn.addEventListener('input', () => {
      shapeShape.radiusFt = Number(rIn.value) || 10;
      rLbl.textContent = `Shape Radius (${shapeShape.radiusFt} ft)`;
      onChanged();
    });
    radRow.append(rLbl, rIn);
    genCard.appendChild(radRow);
  }

  // --- Section 2: Trigger Rules & Check Branching ---
  const trigCard = document.createElement('div');
  trigCard.className = 'lobby-subcard';
  trigCard.style.padding = '8px';
  trigCard.style.display = 'flex';
  trigCard.style.flexDirection = 'column';
  trigCard.style.gap = '6px';

  const trigHdr = document.createElement('div');
  trigHdr.className = 'panel-row';
  const trigTitle = document.createElement('span');
  trigTitle.className = 'panel-label';
  trigTitle.textContent = 'Trigger Rule';

  const trigTypeSelect = document.createElement('select');
  trigTypeSelect.className = 'vtt-select';
  trigTypeSelect.innerHTML = `
    <option value="touch">Touch (Token Overlap / Path)</option>
    <option value="action-check">Action / Check (Player Click or Roll)</option>
    <option value="proximity-los">Proximity & Line of Sight</option>
    <option value="door-interact">Door Interaction (Open / Locked)</option>
    <option value="combat-turn">Combat Turn / Round</option>
    <option value="manual">Manual (GM Fire Only)</option>
    <option value="chained">Chained (Triggered by Another Automation)</option>
  `;
  trigTypeSelect.value = auto.trigger.type;
  trigHdr.append(trigTitle, trigTypeSelect);

  const trigDetailsBox = document.createElement('div');
  trigDetailsBox.style.display = 'flex';
  trigDetailsBox.style.flexDirection = 'column';
  trigDetailsBox.style.gap = '6px';

  function renderTriggerSpecificFields(): void {
    trigDetailsBox.textContent = '';
    const tType = auto.trigger.type;

    if (tType === 'touch') {
      const r = document.createElement('div');
      r.className = 'panel-row';
      r.style.gap = '6px';

      const touchModeSel = document.createElement('select');
      touchModeSel.className = 'vtt-select';
      touchModeSel.style.flex = '1';
      touchModeSel.innerHTML = `
        <option value="enter">On Enter Zone</option>
        <option value="move-through">On Move Through Zone</option>
        <option value="exit">On Exit Zone</option>
      `;
      touchModeSel.value = auto.trigger.touchMode || 'enter';
      touchModeSel.addEventListener('change', () => {
        auto.trigger.touchMode = touchModeSel.value as
          | 'enter'
          | 'exit'
          | 'move-through';
        onChanged();
      });

      const filterSel = document.createElement('select');
      filterSel.className = 'vtt-select';
      filterSel.style.flex = '1';
      filterSel.innerHTML = `
        <option value="pcs">PCs Only</option>
        <option value="npcs">NPCs / Mobs Only</option>
        <option value="all">All Tokens</option>
      `;
      filterSel.value = auto.trigger.targetFilter || 'pcs';
      filterSel.addEventListener('change', () => {
        auto.trigger.targetFilter = filterSel.value as AutomationTargetFilter;
        onChanged();
      });

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'mini-btn';
      const syncStop = () => {
        const stopOn = auto.trigger.interruptMovement !== false;
        stopBtn.textContent = stopOn ? 'Stop Move: Yes' : 'Stop Move: No';
        stopBtn.classList.toggle('active', stopOn);
      };
      syncStop();
      stopBtn.addEventListener('click', () => {
        auto.trigger.interruptMovement = !(
          auto.trigger.interruptMovement !== false
        );
        syncStop();
        onChanged();
      });

      r.append(touchModeSel, filterSel, stopBtn);
      trigDetailsBox.appendChild(r);
    } else if (tType === 'proximity-los') {
      const r = document.createElement('div');
      r.className = 'panel-row';
      r.style.gap = '6px';

      const distIn = document.createElement('input');
      distIn.type = 'number';
      distIn.className = 'vtt-input';
      distIn.style.width = '70px';
      distIn.min = '5';
      distIn.max = '120';
      distIn.step = '5';
      distIn.value = String(auto.trigger.proximityFt ?? 15);
      distIn.title = 'Trigger Distance (ft)';
      distIn.addEventListener('change', () => {
        auto.trigger.proximityFt = Math.max(5, Number(distIn.value) || 15);
        onChanged();
      });

      const losBtn = document.createElement('button');
      losBtn.type = 'button';
      losBtn.className = 'mini-btn';
      const syncReqLos = () => {
        const req = auto.trigger.requireLos !== false;
        losBtn.textContent = req ? 'Require LoS: Yes' : 'Require LoS: No';
        losBtn.classList.toggle('active', req);
      };
      syncReqLos();
      losBtn.addEventListener('click', () => {
        auto.trigger.requireLos = !(auto.trigger.requireLos !== false);
        syncReqLos();
        onChanged();
      });

      const lbl = document.createElement('span');
      lbl.className = 'panel-label';
      lbl.textContent = 'Within (ft):';
      r.append(lbl, distIn, losBtn);
      trigDetailsBox.appendChild(r);
    } else if (tType === 'door-interact') {
      const r = document.createElement('div');
      r.className = 'panel-row';
      r.style.gap = '6px';

      const doorSel = document.createElement('select');
      doorSel.className = 'vtt-select';
      doorSel.style.flex = '1';
      const doors = walls.filter((w) => w.type === 'door');
      doorSel.innerHTML =
        `<option value="">Nearest Door in Zone</option>` +
        doors
          .map(
            (d, i) =>
              `<option value="${d.id}">${d.secret ? 'Secret Door' : 'Door'} #${i + 1} (ID ${d.id})</option>`
          )
          .join('');
      doorSel.value = auto.trigger.doorId ? String(auto.trigger.doorId) : '';
      doorSel.addEventListener('change', () => {
        auto.trigger.doorId = doorSel.value ? Number(doorSel.value) : null;
        onChanged();
      });

      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = 'mini-btn';
      const syncLock = () => {
        const blk = Boolean(auto.trigger.blockDoorOpen);
        lockBtn.textContent = blk ? 'Locked (Block Open)' : 'Allow Open';
        lockBtn.classList.toggle('active', blk);
      };
      syncLock();
      lockBtn.addEventListener('click', () => {
        auto.trigger.blockDoorOpen = !auto.trigger.blockDoorOpen;
        syncLock();
        onChanged();
      });

      r.append(doorSel, lockBtn);
      trigDetailsBox.appendChild(r);
    } else if (tType === 'combat-turn') {
      const r = document.createElement('div');
      r.className = 'panel-row';
      r.style.gap = '6px';

      const timingSel = document.createElement('select');
      timingSel.className = 'vtt-select';
      timingSel.style.flex = '1';
      timingSel.innerHTML = `
        <option value="turn-start">Start of Token's Turn in Zone</option>
        <option value="turn-end">End of Token's Turn in Zone</option>
        <option value="round-start">Start of Every Round</option>
      `;
      timingSel.value = auto.trigger.turnTiming || 'turn-start';
      timingSel.addEventListener('change', () => {
        auto.trigger.turnTiming = timingSel.value as
          | 'turn-start'
          | 'turn-end'
          | 'round-start';
        onChanged();
      });

      const filterSel = document.createElement('select');
      filterSel.className = 'vtt-select';
      filterSel.innerHTML = `
        <option value="all">All Tokens</option>
        <option value="pcs">PCs Only</option>
        <option value="npcs">NPCs / Mobs Only</option>
      `;
      filterSel.value = auto.trigger.targetFilter || 'all';
      filterSel.addEventListener('change', () => {
        auto.trigger.targetFilter = filterSel.value as AutomationTargetFilter;
        onChanged();
      });

      r.append(timingSel, filterSel);
      trigDetailsBox.appendChild(r);
    }
  }

  // PF1e Check Configuration Block
  const checkBox = document.createElement('div');
  checkBox.style.display = 'flex';
  checkBox.style.flexDirection = 'column';
  checkBox.style.gap = '6px';
  checkBox.style.borderTop = '1px solid var(--border-default)';
  checkBox.style.paddingTop = '6px';

  function ensureCheckObj() {
    if (!auto.trigger.check) {
      auto.trigger.check = {
        enabled: false,
        checkType: 'save:ref',
        dc: 15,
        rollMode: 'prompt',
        revealOnSuccess: true,
        disarmOnSuccess: false,
        halfDamageOnSuccess: false,
      };
    }
    return auto.trigger.check;
  }

  function renderCheckConfig(): void {
    checkBox.textContent = '';
    const chk = ensureCheckObj();

    const topRow = document.createElement('div');
    topRow.className = 'panel-row';
    topRow.style.gap = '6px';

    const chkToggle = document.createElement('button');
    chkToggle.type = 'button';
    chkToggle.className = 'mini-btn';
    chkToggle.textContent = chk.enabled
      ? 'Check / Save: Enabled'
      : 'Check / Save: None';
    chkToggle.classList.toggle('active', chk.enabled);
    chkToggle.addEventListener('click', () => {
      chk.enabled = !chk.enabled;
      renderCheckConfig();
      renderEffectsSection();
      onChanged();
    });

    topRow.appendChild(chkToggle);

    if (chk.enabled) {
      const typeSel = document.createElement('select');
      typeSel.className = 'vtt-select';
      typeSel.style.flex = '1';
      for (const opt of CHECK_OPTIONS) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        typeSel.appendChild(o);
      }
      typeSel.value = chk.checkType || 'save:ref';
      typeSel.addEventListener('change', () => {
        chk.checkType = typeSel.value;
        onChanged();
      });

      const dcIn = document.createElement('input');
      dcIn.type = 'number';
      dcIn.className = 'vtt-input';
      dcIn.style.width = '64px';
      dcIn.min = '1';
      dcIn.max = '60';
      dcIn.value = String(chk.dc ?? 15);
      dcIn.title = 'Difficulty Class (DC)';
      dcIn.placeholder = 'DC';
      dcIn.addEventListener('change', () => {
        chk.dc = Math.max(1, Number(dcIn.value) || 15);
        onChanged();
      });

      topRow.append(typeSel, dcIn);
    }

    checkBox.appendChild(topRow);

    if (chk.enabled) {
      const modeRow = document.createElement('div');
      modeRow.className = 'panel-row';
      modeRow.style.gap = '6px';

      const rollModeSel = document.createElement('select');
      rollModeSel.className = 'vtt-select';
      rollModeSel.style.flex = '1';
      rollModeSel.title = 'How the check is rolled';
      rollModeSel.innerHTML = `
        <option value="prompt">Interactive Player Prompt Button</option>
        <option value="public-auto">Public Auto-Roll to Chat</option>
        <option value="secret-gm">Secret GM Auto-Roll</option>
      `;
      rollModeSel.value = chk.rollMode || 'prompt';
      rollModeSel.addEventListener('change', () => {
        chk.rollMode = rollModeSel.value as AutomationCheckRollMode;
        onChanged();
      });

      const disarmBtn = document.createElement('button');
      disarmBtn.type = 'button';
      disarmBtn.className = 'mini-btn';
      disarmBtn.textContent = chk.disarmOnSuccess
        ? 'Disarm on Pass: Yes'
        : 'Disarm on Pass: No';
      disarmBtn.classList.toggle('active', Boolean(chk.disarmOnSuccess));
      disarmBtn.addEventListener('click', () => {
        chk.disarmOnSuccess = !chk.disarmOnSuccess;
        renderCheckConfig();
        onChanged();
      });

      const halfBtn = document.createElement('button');
      halfBtn.type = 'button';
      halfBtn.className = 'mini-btn';
      halfBtn.textContent = chk.halfDamageOnSuccess
        ? 'Half Dmg on Pass'
        : 'Full Dmg';
      halfBtn.classList.toggle('active', Boolean(chk.halfDamageOnSuccess));
      halfBtn.addEventListener('click', () => {
        chk.halfDamageOnSuccess = !chk.halfDamageOnSuccess;
        renderCheckConfig();
        onChanged();
      });

      modeRow.append(rollModeSel, disarmBtn, halfBtn);
      checkBox.appendChild(modeRow);
    }
  }

  trigTypeSelect.addEventListener('change', () => {
    auto.trigger.type = trigTypeSelect.value as AutomationTriggerType;
    if (auto.trigger.type === 'action-check') {
      ensureCheckObj().enabled = true;
    }
    renderTriggerSpecificFields();
    renderCheckConfig();
    renderEffectsSection();
    onChanged();
  });

  renderTriggerSpecificFields();
  renderCheckConfig();
  trigCard.append(trigHdr, trigDetailsBox, checkBox);

  // --- Section 3: Effects Lists (Success/Default + On Failure) ---
  const effectsHost = document.createElement('div');
  effectsHost.style.display = 'flex';
  effectsHost.style.flexDirection = 'column';
  effectsHost.style.gap = '10px';

  function buildEffectListEditor(
    title: string,
    list: AutomationEffect[]
  ): HTMLElement {
    const box = document.createElement('div');
    box.className = 'lobby-subcard';
    box.style.padding = '8px';
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.gap = '6px';

    const hdr = document.createElement('div');
    hdr.className = 'panel-row';
    hdr.style.gap = '6px';

    const lbl = document.createElement('span');
    lbl.className = 'panel-label';
    lbl.style.flex = '1';
    lbl.textContent = `${title} (${list.length})`;

    const addSelect = document.createElement('select');
    addSelect.className = 'vtt-select';
    addSelect.innerHTML = `
      <option value="">+ Add Effect...</option>
      <option value="vfx">Visual Effect (Canvas VFX / Video)</option>
      <option value="sfx">Sound Effect (Synth / Audio URL)</option>
      <option value="reveal-object">Reveal / Mutate Object (Door, Paint, Token)</option>
      <option value="handout">Launch GM Handout Modal</option>
      <option value="codex">Launch Codex Entry</option>
      <option value="chat-damage">Chat Message & Damage Roll</option>
      <option value="lighting-fog">Lighting & Fog of War Mutation</option>
      <option value="teleport">Teleport Triggering Token</option>
      <option value="camera-shake">Camera Pan / Screen Shake</option>
      <option value="chain-automation">Chain / Toggle Another Automation</option>
    `;
    addSelect.addEventListener('change', () => {
      const kind = addSelect.value as AutomationEffectKind;
      if (!kind) return;
      addSelect.value = '';
      list.push(createDefaultEffect(kind));
      renderEffectsSection();
      onChanged();
    });

    hdr.append(lbl, addSelect);
    box.appendChild(hdr);

    for (let i = 0; i < list.length; i++) {
      const eff = list[i];
      box.appendChild(
        renderSingleEffectCard(eff, () => {
          list.splice(i, 1);
          renderEffectsSection();
          onChanged();
        }, () => {
          executeAutomationEffects(auto, [eff], {
            triggeringToken:
              runtime.selectedTokenId !== null
                ? tokens.find((t) => t.id === runtime.selectedTokenId) ?? null
                : null,
          });
        }, onChanged, auto.id)
      );
    }

    return box;
  }

  function renderEffectsSection(): void {
    effectsHost.textContent = '';
    const hasCheck = Boolean(auto.trigger.check?.enabled);
    effectsHost.appendChild(
      buildEffectListEditor(
        hasCheck ? 'On Success Effects' : 'Effects When Triggered',
        auto.effects
      )
    );
    if (hasCheck) {
      if (!auto.failEffects) auto.failEffects = [];
      effectsHost.appendChild(
        buildEffectListEditor('On Failure Effects', auto.failEffects)
      );
    }
  }

  renderEffectsSection();
  container.append(genCard, trigCard, effectsHost);
}

function createDefaultEffect(kind: AutomationEffectKind): AutomationEffect {
  const id = makeEffectId();
  switch (kind) {
    case 'vfx':
      return {
        id,
        kind: 'vfx',
        vfxPreset: 'fireball',
        durationMs: 1800,
        persistent: false,
      };
    case 'sfx':
      return {
        id,
        kind: 'sfx',
        sfxPreset: 'explosion',
        volume: 0.75,
      };
    case 'reveal-object':
      return {
        id,
        kind: 'reveal-object',
        objectType: 'secret-door',
        objectAction: 'reveal',
        targetObjectId: null,
      };
    case 'handout':
      return {
        id,
        kind: 'handout',
        handoutTitle: 'GM Handout',
        handoutText: 'Enter handout text or lore description...',
        audience: 'all',
      };
    case 'codex':
      return {
        id,
        kind: 'codex',
        codexQuery: 'magic',
        audience: 'all',
      };
    case 'chat-damage':
      return {
        id,
        kind: 'chat-damage',
        chatMessage: 'Trap triggered!',
        damageDice: '2d6',
        damageType: 'fire',
        applyDamageToToken: true,
      };
    case 'lighting-fog':
      return {
        id,
        kind: 'lighting-fog',
        lightingAction: 'toggle-light',
        targetLightId: null,
      };
    case 'teleport':
      return {
        id,
        kind: 'teleport',
        teleportX: grid.size * 3.5,
        teleportY: grid.size * 3.5,
      };
    case 'camera-shake':
      return {
        id,
        kind: 'camera-shake',
        panCamera: true,
        shakeIntensity: 9,
        shakeDurationMs: 400,
      };
    case 'chain-automation':
      return {
        id,
        kind: 'chain-automation',
        chainAction: 'fire',
        chainAutomationId: null,
      };
  }
}

function renderSingleEffectCard(
  eff: AutomationEffect,
  onDelete: () => void,
  onTest: () => void,
  onChanged: () => void,
  currentAutoId: number
): HTMLElement {
  const card = document.createElement('div');
  card.style.border = '1px solid var(--border-default)';
  card.style.borderRadius = '6px';
  card.style.padding = '6px';
  card.style.background = 'var(--surface-1)';
  card.style.display = 'flex';
  card.style.flexDirection = 'column';
  card.style.gap = '6px';

  const topRow = document.createElement('div');
  topRow.className = 'panel-row';
  topRow.style.gap = '6px';

  const badge = document.createElement('span');
  badge.className = 'vtt-badge';
  badge.textContent = eff.kind.toUpperCase();

  const delayIn = document.createElement('input');
  delayIn.type = 'number';
  delayIn.className = 'vtt-input';
  delayIn.style.width = '74px';
  delayIn.min = '0';
  delayIn.max = '30000';
  delayIn.step = '100';
  delayIn.value = String(eff.delayMs ?? 0);
  delayIn.title = 'Delay before executing this effect (ms)';
  delayIn.placeholder = '0 ms';
  delayIn.addEventListener('change', () => {
    eff.delayMs = Math.max(0, Number(delayIn.value) || 0);
    onChanged();
  });

  const spacer = document.createElement('span');
  spacer.style.flex = '1';
  spacer.style.fontSize = '11px';
  spacer.style.color = 'var(--text-muted)';
  spacer.textContent = 'Delay (ms)';

  const testBtn = document.createElement('button');
  testBtn.type = 'button';
  testBtn.className = 'mini-btn';
  testBtn.textContent = '▶';
  testBtn.title = 'Test this single effect';
  testBtn.addEventListener('click', onTest);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn-danger-x';
  delBtn.textContent = 'X';
  delBtn.addEventListener('click', onDelete);

  topRow.append(badge, delayIn, spacer, testBtn, delBtn);
  card.appendChild(topRow);

  const body = document.createElement('div');
  body.style.display = 'flex';
  body.style.flexDirection = 'column';
  body.style.gap = '5px';

  if (eff.kind === 'vfx') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const presetSel = document.createElement('select');
    presetSel.className = 'vtt-select';
    presetSel.style.flex = '1';

    const urlIn = document.createElement('input');
    urlIn.type = 'text';
    urlIn.className = 'vtt-input';
    urlIn.placeholder = 'Optional custom WebM / GIF / PNG URL...';
    urlIn.value = eff.mediaUrl || '';

    const builtinVfxOptions: Array<{ value: VfxPresetKind; label: string }> = [
      { value: 'fireball', label: 'Fireball Explosion' },
      { value: 'lightning', label: 'Lightning Arcs' },
      { value: 'poison-cloud', label: 'Poison / Acid Cloud' },
      { value: 'frost-nova', label: 'Frost Nova' },
      { value: 'magic-rune', label: 'Arcane Magic Rune' },
      { value: 'pit-collapse', label: 'Pit / Floor Collapse' },
      { value: 'dart-volley', label: 'Dart / Blade Volley' },
      { value: 'healing-glow', label: 'Healing / Divine Glow' },
    ];

    const vfxAssets: AutomationAsset[] = automationAssets.filter(
      (a) => a.kind === 'vfx'
    );
    const journalVfxItems = journalMediaItems.filter(
      (h) =>
        h.nodeType === 'file' &&
        (h.fileKind === 'image' || h.fileKind === 'video') &&
        !h.linkedAutomationAssetId &&
        Boolean(h.fileUrl || h.externalUrl)
    );

    for (const opt of builtinVfxOptions) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      presetSel.appendChild(o);
    }

    for (const asset of vfxAssets) {
      const o = document.createElement('option');
      o.value = `asset:${asset.id}`;
      o.textContent = `${asset.name} (Uploaded)`;
      presetSel.appendChild(o);
    }

    for (const jItem of journalVfxItems) {
      const o = document.createElement('option');
      o.value = `journal:${jItem.id}`;
      o.textContent = `${jItem.name} (Journal)`;
      presetSel.appendChild(o);
    }

    const customOpt = document.createElement('option');
    customOpt.value = 'custom-media';
    customOpt.textContent = 'Custom Video / GIF / Image URL';
    presetSel.appendChild(customOpt);

    const trimmedMediaUrl = eff.mediaUrl?.trim();
    const matchedVfxAsset = trimmedMediaUrl
      ? vfxAssets.find((a) => a.url === trimmedMediaUrl)
      : undefined;
    const matchedJournalVfx =
      !matchedVfxAsset && trimmedMediaUrl
        ? journalVfxItems.find(
            (h) => (h.fileUrl || h.externalUrl) === trimmedMediaUrl
          )
        : undefined;

    if (matchedVfxAsset) {
      presetSel.value = `asset:${matchedVfxAsset.id}`;
    } else if (matchedJournalVfx) {
      presetSel.value = `journal:${matchedJournalVfx.id}`;
    } else {
      presetSel.value = eff.vfxPreset || 'fireball';
    }

    presetSel.addEventListener('change', () => {
      const val = presetSel.value;
      if (val.startsWith('asset:')) {
        const assetId = Number(val.slice('asset:'.length));
        const picked = vfxAssets.find((a) => a.id === assetId);
        if (picked) {
          eff.vfxPreset = 'custom-media';
          eff.mediaUrl = picked.url;
          urlIn.value = picked.url;
        }
      } else if (val.startsWith('journal:')) {
        const jId = Number(val.slice('journal:'.length));
        const picked = journalVfxItems.find((h) => h.id === jId);
        const pickedUrl = picked?.fileUrl || picked?.externalUrl || '';
        if (pickedUrl) {
          eff.vfxPreset = 'custom-media';
          eff.mediaUrl = pickedUrl;
          urlIn.value = pickedUrl;
        }
      } else {
        eff.vfxPreset = val as VfxPresetKind;
        if (val !== 'custom-media') {
          eff.mediaUrl = '';
          urlIn.value = '';
        }
      }
      onChanged();
    });

    const persistBtn = document.createElement('button');
    persistBtn.type = 'button';
    persistBtn.className = 'mini-btn';
    const syncPersist = () => {
      persistBtn.textContent = eff.persistent ? 'Loop / Persist' : 'One-Shot';
      persistBtn.classList.toggle('active', Boolean(eff.persistent));
    };
    syncPersist();
    persistBtn.addEventListener('click', () => {
      eff.persistent = !eff.persistent;
      syncPersist();
      onChanged();
    });

    r1.append(presetSel, persistBtn);

    urlIn.addEventListener('change', () => {
      eff.mediaUrl = urlIn.value.trim();
      const matched = eff.mediaUrl
        ? vfxAssets.find((a) => a.url === eff.mediaUrl)
        : undefined;
      const matchedJ =
        !matched && eff.mediaUrl
          ? journalVfxItems.find(
              (h) => (h.fileUrl || h.externalUrl) === eff.mediaUrl
            )
          : undefined;
      if (matched) {
        eff.vfxPreset = 'custom-media';
        presetSel.value = `asset:${matched.id}`;
      } else if (matchedJ) {
        eff.vfxPreset = 'custom-media';
        presetSel.value = `journal:${matchedJ.id}`;
      } else if (eff.mediaUrl) {
        eff.vfxPreset = 'custom-media';
        presetSel.value = 'custom-media';
      }
      onChanged();
    });

    body.append(r1, urlIn);
  } else if (eff.kind === 'sfx') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const presetSel = document.createElement('select');
    presetSel.className = 'vtt-select';
    presetSel.style.flex = '1';

    const urlIn = document.createElement('input');
    urlIn.type = 'text';
    urlIn.className = 'vtt-input';
    urlIn.placeholder = 'Optional custom audio URL...';
    urlIn.value = eff.audioUrl || '';

    const builtinSfxOptions: Array<{ value: SfxPresetKind; label: string }> = [
      { value: 'click', label: 'Mechanical Click / Tripwire' },
      { value: 'explosion', label: 'Explosion / Blast Boom' },
      { value: 'stone-grind', label: 'Stone Door / Pit Grinding' },
      { value: 'magic-chime', label: 'Arcane Chime / Discovery' },
      { value: 'blade-slash', label: 'Scythe / Blade Slash' },
      { value: 'alarm-horn', label: 'Dungeon Alarm Horn' },
    ];

    const sfxAssets: AutomationAsset[] = automationAssets.filter(
      (a) => a.kind === 'sfx'
    );
    const journalSfxItems = journalMediaItems.filter(
      (h) =>
        h.nodeType === 'file' &&
        h.fileKind === 'audio' &&
        !h.linkedAutomationAssetId &&
        Boolean(h.fileUrl || h.externalUrl)
    );

    for (const opt of builtinSfxOptions) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      presetSel.appendChild(o);
    }

    for (const asset of sfxAssets) {
      const o = document.createElement('option');
      o.value = `asset:${asset.id}`;
      o.textContent = `${asset.name} (Uploaded)`;
      presetSel.appendChild(o);
    }

    for (const jItem of journalSfxItems) {
      const o = document.createElement('option');
      o.value = `journal:${jItem.id}`;
      o.textContent = `${jItem.name} (Journal)`;
      presetSel.appendChild(o);
    }

    const customOpt = document.createElement('option');
    customOpt.value = 'custom-url';
    customOpt.textContent = 'Custom Audio URL (MP3/WAV/OGG)';
    presetSel.appendChild(customOpt);

    const trimmedAudioUrl = eff.audioUrl?.trim();
    const matchedSfxAsset = trimmedAudioUrl
      ? sfxAssets.find((a) => a.url === trimmedAudioUrl)
      : undefined;
    const matchedJournalSfx =
      !matchedSfxAsset && trimmedAudioUrl
        ? journalSfxItems.find(
            (h) => (h.fileUrl || h.externalUrl) === trimmedAudioUrl
          )
        : undefined;

    if (matchedSfxAsset) {
      presetSel.value = `asset:${matchedSfxAsset.id}`;
    } else if (matchedJournalSfx) {
      presetSel.value = `journal:${matchedJournalSfx.id}`;
    } else {
      presetSel.value = eff.sfxPreset || 'click';
    }

    presetSel.addEventListener('change', () => {
      const val = presetSel.value;
      if (val.startsWith('asset:')) {
        const assetId = Number(val.slice('asset:'.length));
        const picked = sfxAssets.find((a) => a.id === assetId);
        if (picked) {
          eff.sfxPreset = 'custom-url';
          eff.audioUrl = picked.url;
          urlIn.value = picked.url;
        }
      } else if (val.startsWith('journal:')) {
        const jId = Number(val.slice('journal:'.length));
        const picked = journalSfxItems.find((h) => h.id === jId);
        const pickedUrl = picked?.fileUrl || picked?.externalUrl || '';
        if (pickedUrl) {
          eff.sfxPreset = 'custom-url';
          eff.audioUrl = pickedUrl;
          urlIn.value = pickedUrl;
        }
      } else {
        eff.sfxPreset = val as SfxPresetKind;
        if (val !== 'custom-url') {
          eff.audioUrl = '';
          urlIn.value = '';
        }
      }
      onChanged();
    });

    urlIn.addEventListener('change', () => {
      eff.audioUrl = urlIn.value.trim();
      const matched = eff.audioUrl
        ? sfxAssets.find((a) => a.url === eff.audioUrl)
        : undefined;
      const matchedJ =
        !matched && eff.audioUrl
          ? journalSfxItems.find(
              (h) => (h.fileUrl || h.externalUrl) === eff.audioUrl
            )
          : undefined;
      if (matched) {
        eff.sfxPreset = 'custom-url';
        presetSel.value = `asset:${matched.id}`;
      } else if (matchedJ) {
        eff.sfxPreset = 'custom-url';
        presetSel.value = `journal:${matchedJ.id}`;
      } else if (eff.audioUrl) {
        eff.sfxPreset = 'custom-url';
        presetSel.value = 'custom-url';
      }
      onChanged();
    });

    r1.append(presetSel);
    body.append(r1, urlIn);
  } else if (eff.kind === 'reveal-object') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const objTypeSel = document.createElement('select');
    objTypeSel.className = 'vtt-select';
    objTypeSel.innerHTML = `
      <option value="secret-door">Secret Door</option>
      <option value="door">Door</option>
      <option value="paint">Paint / Map Object</option>
      <option value="token">NPC / Mob Token</option>
    `;
    objTypeSel.value = eff.objectType || 'secret-door';

    const actSel = document.createElement('select');
    actSel.className = 'vtt-select';
    actSel.innerHTML = `
      <option value="reveal">Reveal to Players</option>
      <option value="hide">Hide from Players</option>
      <option value="open">Open Door</option>
      <option value="close">Close Door</option>
      <option value="toggle">Toggle</option>
    `;
    actSel.value = eff.objectAction || 'reveal';
    actSel.addEventListener('change', () => {
      eff.objectAction = actSel.value as AutomationEffect['objectAction'];
      onChanged();
    });

    const targetSel = document.createElement('select');
    targetSel.className = 'vtt-select';
    targetSel.style.flex = '1';

    const populateTargets = () => {
      const t = eff.objectType || 'secret-door';
      if (t === 'door' || t === 'secret-door') {
        const list = walls.filter((w) => w.type === 'door');
        targetSel.innerHTML =
          `<option value="">Nearest Door in Zone</option>` +
          list
            .map(
              (d, idx) =>
                `<option value="${d.id}">${d.secret ? 'Secret Door' : 'Door'} #${idx + 1} (ID ${d.id})</option>`
            )
            .join('');
      } else if (t === 'paint') {
        targetSel.innerHTML =
          `<option value="">All Paint Objects in Scene</option>` +
          paintObjects
            .map(
              (p, idx) =>
                `<option value="${p.id}">Paint ${p.type} #${idx + 1} (ID ${p.id})</option>`
            )
            .join('');
      } else {
        targetSel.innerHTML =
          `<option value="">All NPCs / Mobs in Zone</option>` +
          tokens
            .map(
              (tok) =>
                `<option value="${tok.id}">${tok.label} (ID ${tok.id})</option>`
            )
            .join('');
      }
      targetSel.value =
        eff.targetObjectId !== null && eff.targetObjectId !== undefined
          ? String(eff.targetObjectId)
          : '';
    };
    populateTargets();

    objTypeSel.addEventListener('change', () => {
      eff.objectType = objTypeSel.value as AutomationEffect['objectType'];
      eff.targetObjectId = null;
      populateTargets();
      onChanged();
    });
    targetSel.addEventListener('change', () => {
      eff.targetObjectId = targetSel.value ? Number(targetSel.value) : null;
      onChanged();
    });

    r1.append(objTypeSel, actSel);
    body.append(r1, targetSel);
  } else if (eff.kind === 'handout') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const titleIn = document.createElement('input');
    titleIn.type = 'text';
    titleIn.className = 'vtt-input';
    titleIn.style.flex = '1';
    titleIn.placeholder = 'Handout Title';
    titleIn.value = eff.handoutTitle || '';
    titleIn.addEventListener('change', () => {
      eff.handoutTitle = titleIn.value;
      onChanged();
    });

    const audSel = document.createElement('select');
    audSel.className = 'vtt-select';
    audSel.innerHTML = `
      <option value="all">All Players</option>
      <option value="triggering-player">Triggering Player</option>
      <option value="gm-only">GM Only</option>
    `;
    audSel.value = eff.audience || 'all';
    audSel.addEventListener('change', () => {
      eff.audience = audSel.value as AutomationAudience;
      onChanged();
    });
    r1.append(titleIn, audSel);

    const mediaRow = document.createElement('div');
    mediaRow.className = 'panel-row';
    mediaRow.style.gap = '6px';

    const assetSel = document.createElement('select');
    assetSel.className = 'vtt-select';
    assetSel.style.width = '160px';

    const imgIn = document.createElement('input');
    imgIn.type = 'text';
    imgIn.className = 'vtt-input';
    imgIn.style.flex = '1';
    imgIn.placeholder = 'Optional Image / Video URL...';
    imgIn.value = eff.handoutImageUrl || '';

    const visualAssets = automationAssets.filter((a) => a.kind === 'vfx');
    const journalVisuals = journalMediaItems.filter(
      (h) =>
        h.nodeType === 'file' &&
        (h.fileKind === 'image' || h.fileKind === 'video') &&
        !h.linkedAutomationAssetId &&
        Boolean(h.fileUrl || h.externalUrl)
    );
    const allVisualOptions: Array<{ url: string; label: string }> = [
      ...visualAssets.map((a) => ({ url: a.url, label: a.name })),
      ...journalVisuals.map((h) => ({
        url: (h.fileUrl || h.externalUrl)!,
        label: `${h.name} (Journal)`,
      })),
    ];

    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'Select Journal / Uploaded Media...';
    assetSel.appendChild(noneOpt);
    for (const opt of allVisualOptions) {
      const o = document.createElement('option');
      o.value = opt.url;
      o.textContent = opt.label;
      assetSel.appendChild(o);
    }

    if (
      eff.handoutImageUrl &&
      allVisualOptions.some((a) => a.url === eff.handoutImageUrl)
    ) {
      assetSel.value = eff.handoutImageUrl;
    }

    assetSel.addEventListener('change', () => {
      if (assetSel.value) {
        eff.handoutImageUrl = assetSel.value;
        imgIn.value = assetSel.value;
        onChanged();
      }
    });

    imgIn.addEventListener('change', () => {
      eff.handoutImageUrl = imgIn.value.trim();
      assetSel.value = allVisualOptions.some(
        (a) => a.url === eff.handoutImageUrl
      )
        ? eff.handoutImageUrl
        : '';
      onChanged();
    });

    mediaRow.append(assetSel, imgIn);

    const txtIn = document.createElement('textarea');
    txtIn.className = 'vtt-input';
    txtIn.rows = 3;
    txtIn.placeholder = 'Handout lore text / note...';
    txtIn.value = eff.handoutText || '';
    txtIn.addEventListener('change', () => {
      eff.handoutText = txtIn.value;
      onChanged();
    });

    body.append(r1, mediaRow, txtIn);
  } else if (eff.kind === 'codex') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const qIn = document.createElement('input');
    qIn.type = 'text';
    qIn.className = 'vtt-input';
    qIn.style.flex = '1';
    qIn.placeholder = 'Codex Rule Title, Slug, or ID (e.g. Fireball, Goblin, archive/1)';
    qIn.value = eff.codexQuery || '';
    qIn.addEventListener('change', () => {
      eff.codexQuery = qIn.value.trim();
      onChanged();
    });

    const audSel = document.createElement('select');
    audSel.className = 'vtt-select';
    audSel.innerHTML = `
      <option value="all">All Players</option>
      <option value="triggering-player">Triggering Player</option>
      <option value="gm-only">GM Only</option>
    `;
    audSel.value = eff.audience || 'all';
    audSel.addEventListener('change', () => {
      eff.audience = audSel.value as AutomationAudience;
      onChanged();
    });

    r1.append(qIn, audSel);
    body.appendChild(r1);
  } else if (eff.kind === 'chat-damage') {
    const msgIn = document.createElement('input');
    msgIn.type = 'text';
    msgIn.className = 'vtt-input';
    msgIn.placeholder = 'Chat announcement message...';
    msgIn.value = eff.chatMessage || '';
    msgIn.addEventListener('change', () => {
      eff.chatMessage = msgIn.value;
      onChanged();
    });

    const r2 = document.createElement('div');
    r2.className = 'panel-row';
    r2.style.gap = '6px';

    const diceIn = document.createElement('input');
    diceIn.type = 'text';
    diceIn.className = 'vtt-input';
    diceIn.style.width = '90px';
    diceIn.placeholder = 'Dice (e.g. 2d6)';
    diceIn.value = eff.damageDice || '';
    diceIn.addEventListener('change', () => {
      eff.damageDice = diceIn.value.trim();
      onChanged();
    });

    const typeIn = document.createElement('input');
    typeIn.type = 'text';
    typeIn.className = 'vtt-input';
    typeIn.style.flex = '1';
    typeIn.placeholder = 'Damage type (e.g. fire)';
    typeIn.value = eff.damageType || '';
    typeIn.addEventListener('change', () => {
      eff.damageType = typeIn.value.trim();
      onChanged();
    });

    const hpBtn = document.createElement('button');
    hpBtn.type = 'button';
    hpBtn.className = 'mini-btn';
    const syncHp = () => {
      hpBtn.textContent = eff.applyDamageToToken
        ? 'Deduct HP: Yes'
        : 'Deduct HP: No';
      hpBtn.classList.toggle('active', Boolean(eff.applyDamageToToken));
    };
    syncHp();
    hpBtn.addEventListener('click', () => {
      eff.applyDamageToToken = !eff.applyDamageToToken;
      syncHp();
      onChanged();
    });

    r2.append(diceIn, typeIn, hpBtn);
    body.append(msgIn, r2);
  } else if (eff.kind === 'lighting-fog') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const actSel = document.createElement('select');
    actSel.className = 'vtt-select';
    actSel.style.flex = '1';
    actSel.innerHTML = `
      <option value="toggle-light">Toggle Light Source(s)</option>
      <option value="enable-light">Turn Light Source(s) On</option>
      <option value="disable-light">Extinguish Light Source(s)</option>
      <option value="set-ambient">Set Scene Ambient Light</option>
      <option value="reveal-fog">Reveal Fog in Zone</option>
      <option value="cover-fog">Cover Fog in Zone</option>
    `;
    actSel.value = eff.lightingAction || 'toggle-light';

    const subSel = document.createElement('select');
    subSel.className = 'vtt-select';
    subSel.style.flex = '1';

    const syncSub = () => {
      if (eff.lightingAction === 'set-ambient') {
        subSel.style.display = '';
        subSel.innerHTML = `
          <option value="darkness">Darkness</option>
          <option value="dim">Dim</option>
          <option value="normal">Normal</option>
          <option value="bright">Bright</option>
        `;
        subSel.value = eff.ambientLevel || 'darkness';
      } else if (
        eff.lightingAction === 'reveal-fog' ||
        eff.lightingAction === 'cover-fog'
      ) {
        subSel.style.display = 'none';
      } else {
        subSel.style.display = '';
        subSel.innerHTML =
          `<option value="">All Lights in Zone</option>` +
          lights
            .map((l) => `<option value="${l.id}">${l.name} (ID ${l.id})</option>`)
            .join('');
        subSel.value =
          eff.targetLightId !== null && eff.targetLightId !== undefined
            ? String(eff.targetLightId)
            : '';
      }
    };
    syncSub();

    actSel.addEventListener('change', () => {
      eff.lightingAction = actSel.value as AutomationEffect['lightingAction'];
      syncSub();
      onChanged();
    });

    subSel.addEventListener('change', () => {
      if (eff.lightingAction === 'set-ambient') {
        eff.ambientLevel = subSel.value as AmbientLightLevel;
      } else {
        eff.targetLightId = subSel.value ? Number(subSel.value) : null;
      }
      onChanged();
    });

    r1.append(actSel, subSel);
    body.appendChild(r1);
  } else if (eff.kind === 'teleport') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const xIn = document.createElement('input');
    xIn.type = 'number';
    xIn.className = 'vtt-input';
    xIn.style.flex = '1';
    xIn.placeholder = 'Target X (px)';
    xIn.value = String(Math.round(eff.teleportX ?? 224));
    xIn.addEventListener('change', () => {
      eff.teleportX = Number(xIn.value) || 0;
      onChanged();
    });

    const yIn = document.createElement('input');
    yIn.type = 'number';
    yIn.className = 'vtt-input';
    yIn.style.flex = '1';
    yIn.placeholder = 'Target Y (px)';
    yIn.value = String(Math.round(eff.teleportY ?? 224));
    yIn.addEventListener('change', () => {
      eff.teleportY = Number(yIn.value) || 0;
      onChanged();
    });

    const useSelTokBtn = document.createElement('button');
    useSelTokBtn.type = 'button';
    useSelTokBtn.className = 'mini-btn';
    useSelTokBtn.textContent = 'Use Selected Token Pos';
    useSelTokBtn.addEventListener('click', () => {
      const tok =
        runtime.selectedTokenId !== null
          ? tokens.find((t) => t.id === runtime.selectedTokenId)
          : null;
      if (tok) {
        eff.teleportX = Math.round(tok.x);
        eff.teleportY = Math.round(tok.y);
        xIn.value = String(eff.teleportX);
        yIn.value = String(eff.teleportY);
        onChanged();
      }
    });

    r1.append(xIn, yIn, useSelTokBtn);
    body.appendChild(r1);
  } else if (eff.kind === 'camera-shake') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const panBtn = document.createElement('button');
    panBtn.type = 'button';
    panBtn.className = 'mini-btn';
    const syncPan = () => {
      panBtn.textContent = eff.panCamera ? 'Center Camera: Yes' : 'Center Camera: No';
      panBtn.classList.toggle('active', Boolean(eff.panCamera));
    };
    syncPan();
    panBtn.addEventListener('click', () => {
      eff.panCamera = !eff.panCamera;
      syncPan();
      onChanged();
    });

    const intIn = document.createElement('input');
    intIn.type = 'number';
    intIn.className = 'vtt-input';
    intIn.style.width = '80px';
    intIn.min = '0';
    intIn.max = '40';
    intIn.value = String(eff.shakeIntensity ?? 8);
    intIn.title = 'Shake Intensity (px)';
    intIn.addEventListener('change', () => {
      eff.shakeIntensity = Math.max(0, Number(intIn.value) || 0);
      onChanged();
    });

    r1.append(panBtn, intIn);
    body.appendChild(r1);
  } else if (eff.kind === 'chain-automation') {
    const r1 = document.createElement('div');
    r1.className = 'panel-row';
    r1.style.gap = '6px';

    const targetSel = document.createElement('select');
    targetSel.className = 'vtt-select';
    targetSel.style.flex = '1';
    const others = automations.filter((a) => a.id !== currentAutoId);
    targetSel.innerHTML =
      `<option value="">Select Target Automation...</option>` +
      others
        .map((a) => `<option value="${a.id}">${a.name}</option>`)
        .join('');
    targetSel.value =
      eff.chainAutomationId !== null && eff.chainAutomationId !== undefined
        ? String(eff.chainAutomationId)
        : '';
    targetSel.addEventListener('change', () => {
      eff.chainAutomationId = targetSel.value ? Number(targetSel.value) : null;
      onChanged();
    });

    const actSel = document.createElement('select');
    actSel.className = 'vtt-select';
    actSel.innerHTML = `
      <option value="fire">Fire Target</option>
      <option value="disarm">Set Disarmed</option>
      <option value="arm">Set Armed</option>
      <option value="enable">Turn On (Enable)</option>
      <option value="disable">Turn Off (Disable)</option>
      <option value="toggle">Toggle On/Off</option>
      <option value="reset">Reset Fired / Disarmed State</option>
    `;
    actSel.value = eff.chainAction || 'fire';
    actSel.addEventListener('change', () => {
      eff.chainAction = actSel.value as AutomationEffect['chainAction'];
      onChanged();
    });

    r1.append(targetSel, actSel);
    body.appendChild(r1);
  }

  card.appendChild(body);
  return card;
}
