import { api } from '../api';
import type {
  CampaignSummary,
  CharacterCategory,
  Pf1eCharacter,
  User,
  UserRole,
} from '../types';
import { PAINT_PALETTE } from './paintWindow';
import { applyThemeColor, getSavedThemeColor } from './theme';
import {
  closeAllCharacterWizards,
  openCharacterWizard,
} from './characterWizard';

export interface LobbyViewController {
  show: (user: User) => Promise<void>;
  hide: () => void;
}

function createDangerXButton(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-danger-x';
  btn.textContent = '✕';
  return btn;
}

function createLobbyAccordion(
  titleText: string,
  initiallyOpen: boolean
): {
  card: HTMLElement;
  body: HTMLDivElement;
  setOpen: (open: boolean) => void;
} {
  const card = document.createElement('section');
  card.className = 'page-card';
  let isOpen = initiallyOpen;

  const headerBtn = document.createElement('button');
  headerBtn.type = 'button';
  headerBtn.className = 'lobby-accordion-header';
  headerBtn.textContent = titleText;

  const body = document.createElement('div');
  body.className = 'page-card-body';

  function render(): void {
    card.classList.toggle('collapsed', !isOpen);
  }

  headerBtn.addEventListener('click', () => {
    isOpen = !isOpen;
    render();
  });

  render();
  card.append(headerBtn, body);

  return {
    card,
    body,
    setOpen: (open: boolean) => {
      isOpen = open;
      render();
    },
  };
}

export function createLobbyView(callbacks: {
  onEnterCampaign: (campaignId: number, role: UserRole) => Promise<void>;
  onLogout: () => void;
}): LobbyViewController {
  const overlay = document.createElement('div');
  overlay.className = 'page-overlay';
  overlay.style.display = 'none';

  const shell = document.createElement('div');
  shell.className = 'lobby-shell';

  // Top Bar
  const topBar = document.createElement('div');
  topBar.className = 'page-card';

  const topHeader = document.createElement('div');
  topHeader.className = 'page-card-header';

  const userLeft = document.createElement('div');
  userLeft.style.display = 'flex';
  userLeft.style.alignItems = 'center';
  userLeft.style.gap = '10px';

  const userTitle = document.createElement('span');
  userTitle.className = 'page-card-title';

  let selectedThemeColor = getSavedThemeColor();
  const colorBtn = document.createElement('button');
  colorBtn.type = 'button';
  colorBtn.className = 'paint-swatch';
  colorBtn.style.width = '26px';
  colorBtn.style.height = '26px';
  colorBtn.style.flexShrink = '0';
  colorBtn.style.background = selectedThemeColor;
  colorBtn.title = 'Choose UI theme color';

  userLeft.append(userTitle, colorBtn);

  const logoutBtn = document.createElement('button');
  logoutBtn.type = 'button';
  logoutBtn.className = 'vtt-bar-btn';
  logoutBtn.textContent = 'Sign Out';

  const paletteBox = document.createElement('div');
  paletteBox.className = 'paint-colors-box';
  paletteBox.style.margin = '10px 14px';
  paletteBox.style.display = 'none';
  const paletteGrid = document.createElement('div');
  paletteGrid.className = 'paint-palette-grid';
  const swatchBtns = new Map<string, HTMLButtonElement>();

  function syncThemePaletteUI(): void {
    const activeHex = selectedThemeColor.toLowerCase();
    colorBtn.style.background = selectedThemeColor;
    for (const [hex, sw] of swatchBtns) {
      sw.classList.toggle('active', hex === activeHex);
    }
  }

  for (const hex of PAINT_PALETTE) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'paint-swatch';
    sw.style.background = hex;
    sw.addEventListener('click', () => {
      selectedThemeColor = hex;
      applyThemeColor(hex, currentUser?.id);
      paletteBox.style.display = 'none';
      syncThemePaletteUI();
    });
    swatchBtns.set(hex.toLowerCase(), sw);
    paletteGrid.appendChild(sw);
  }
  paletteBox.appendChild(paletteGrid);
  syncThemePaletteUI();

  colorBtn.addEventListener('click', () => {
    paletteBox.style.display =
      paletteBox.style.display === 'none' ? 'flex' : 'none';
  });

  topHeader.append(userLeft, logoutBtn);
  topBar.append(topHeader, paletteBox);

  // 1. Merged Campaigns Accordion (default expanded)
  const campaignsAcc = createLobbyAccordion('Campaigns', true);

  // 2. Character Vault Accordion (Lobby characters, multi-campaign link, Save As, Hero Lab Import)
  const vaultAcc = createLobbyAccordion('Character Vault', true);

  // 3. Admin Specific: User Management Accordion (default collapsed)
  const userMgmtAcc = createLobbyAccordion('User Management', false);

  shell.append(topBar, campaignsAcc.card, vaultAcc.card, userMgmtAcc.card);
  overlay.appendChild(shell);
  document.body.appendChild(overlay);

  let currentUser: User | null = null;

  logoutBtn.addEventListener('click', async () => {
    await api.logout().catch(() => {});
    currentUser = null;
    callbacks.onLogout();
  });

  async function renderCampaigns(
    campaigns: CampaignSummary[],
    canCreate: boolean
  ): Promise<void> {
    const body = campaignsAcc.body;
    body.textContent = '';

    // Create Campaign: just Name + Create
    if (canCreate) {
      const createForm = document.createElement('form');
      createForm.className = 'lobby-inline-form';

      const nameGroup = document.createElement('div');
      nameGroup.className = 'field-group';
      const nameLabel = document.createElement('label');
      nameLabel.className = 'field-label';
      nameLabel.htmlFor = 'new-campaign-name';
      nameLabel.textContent = 'New Campaign';
      const nameInput = document.createElement('input');
      nameInput.id = 'new-campaign-name';
      nameInput.type = 'text';
      nameInput.className = 'vtt-input';
      nameGroup.append(nameLabel, nameInput);

      const createBtn = document.createElement('button');
      createBtn.type = 'submit';
      createBtn.className = 'mini-btn';
      createBtn.textContent = 'Create';

      createForm.append(nameGroup, createBtn);
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = nameInput.value.trim();
        if (!name) return;
        nameInput.value = '';
        await api.createCampaign(name);
        await refreshLobby();
      });
      body.appendChild(createForm);

      const divider = document.createElement('hr');
      divider.className = 'lobby-divider';
      body.appendChild(divider);

      const sectionLabel = document.createElement('div');
      sectionLabel.className = 'lobby-section-label';
      sectionLabel.textContent = 'Campaigns';
      body.appendChild(sectionLabel);
    }

    const listEl = document.createElement('div');
    listEl.className = 'vtt-list';

    if (campaigns.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vtt-status-text';
      empty.textContent = 'No campaigns assigned.';
      listEl.appendChild(empty);
      body.appendChild(listEl);
      return;
    }

    for (const c of campaigns) {
      const card = document.createElement('div');
      card.className = 'lobby-subcard';

      const topRow = document.createElement('div');
      topRow.className = 'panel-row';

      if (c.myRole === 'gm') {
        const renameInput = document.createElement('input');
        renameInput.type = 'text';
        renameInput.className = 'vtt-input';
        renameInput.style.flex = '1';
        renameInput.style.minWidth = '110px';
        renameInput.value = c.name;

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'mini-btn';
        saveBtn.textContent = 'Save';
        saveBtn.addEventListener('click', async () => {
          const nextName = renameInput.value.trim();
          if (!nextName) return;
          await api.renameCampaign(c.id, nextName);
          await refreshLobby();
        });

        const roleBadge = document.createElement('span');
        roleBadge.className = 'vtt-badge';
        roleBadge.textContent = c.myRole;

        const enterBtn = document.createElement('button');
        enterBtn.type = 'button';
        enterBtn.className = 'vtt-bar-btn';
        enterBtn.textContent = 'Enter';
        enterBtn.addEventListener('click', async () => {
          enterBtn.disabled = true;
          try {
            const res = await api.enterCampaign(c.id);
            await callbacks.onEnterCampaign(res.campaignId, res.role);
          } finally {
            enterBtn.disabled = false;
          }
        });

        const delBtn = createDangerXButton();
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(`Delete campaign "${c.name}" and all its scenes?`)) return;
          await api.deleteCampaign(c.id);
          await refreshLobby();
        });

        topRow.append(renameInput, saveBtn, roleBadge, enterBtn, delBtn);
        card.appendChild(topRow);

        if (c.members.length > 0) {
          const chips = document.createElement('div');
          chips.className = 'lobby-member-chips';
          for (const m of c.members) {
            const chip = document.createElement('div');
            chip.className = 'lobby-member-chip';

            const label = document.createElement('span');
            label.textContent = `${m.displayName} (${m.role})`;
            chip.appendChild(label);

            if (m.userId !== currentUser?.id) {
              const remBtn = createDangerXButton();
              remBtn.addEventListener('click', async () => {
                await api.removeCampaignMember(c.id, m.userId);
                await refreshLobby();
              });
              chip.appendChild(remBtn);
            }
            chips.appendChild(chip);
          }
          card.appendChild(chips);
        }
      } else {
        const nameSpan = document.createElement('span');
        nameSpan.textContent = c.name;

        const right = document.createElement('div');
        right.className = 'panel-row';

        const roleBadge = document.createElement('span');
        roleBadge.className = 'vtt-badge';
        roleBadge.textContent = c.myRole;

        const enterBtn = document.createElement('button');
        enterBtn.type = 'button';
        enterBtn.className = 'vtt-bar-btn';
        enterBtn.textContent = 'Enter';
        enterBtn.addEventListener('click', async () => {
          enterBtn.disabled = true;
          try {
            const res = await api.enterCampaign(c.id);
            await callbacks.onEnterCampaign(res.campaignId, res.role);
          } finally {
            enterBtn.disabled = false;
          }
        });

        right.append(roleBadge, enterBtn);
        topRow.append(nameSpan, right);
        card.appendChild(topRow);
      }

      listEl.appendChild(card);
    }

    body.appendChild(listEl);
  }

  async function renderUserManagement(): Promise<void> {
    const isAdmin = Boolean(currentUser?.isAdmin);
    userMgmtAcc.card.style.display = isAdmin ? 'flex' : 'none';
    if (!isAdmin) return;

    const body = userMgmtAcc.body;
    body.textContent = '';

    const createForm = document.createElement('form');
    createForm.className = 'lobby-subcard';

    const row1 = document.createElement('div');
    row1.className = 'panel-row';

    const uGroup = document.createElement('div');
    uGroup.className = 'field-group';
    const uLabel = document.createElement('label');
    uLabel.className = 'field-label';
    uLabel.htmlFor = 'admin-new-username';
    uLabel.textContent = 'Username';
    const uInput = document.createElement('input');
    uInput.id = 'admin-new-username';
    uInput.type = 'text';
    uInput.className = 'vtt-input';
    uGroup.append(uLabel, uInput);

    const dGroup = document.createElement('div');
    dGroup.className = 'field-group';
    const dLabel = document.createElement('label');
    dLabel.className = 'field-label';
    dLabel.htmlFor = 'admin-new-displayname';
    dLabel.textContent = 'Display Name';
    const dInput = document.createElement('input');
    dInput.id = 'admin-new-displayname';
    dInput.type = 'text';
    dInput.className = 'vtt-input';
    dGroup.append(dLabel, dInput);

    const pGroup = document.createElement('div');
    pGroup.className = 'field-group';
    const pLabel = document.createElement('label');
    pLabel.className = 'field-label';
    pLabel.htmlFor = 'admin-new-password';
    pLabel.textContent = 'Password';
    const pInput = document.createElement('input');
    pInput.id = 'admin-new-password';
    pInput.type = 'password';
    pInput.className = 'vtt-input';
    pGroup.append(pLabel, pInput);

    row1.append(uGroup, dGroup, pGroup);

    const optsRow = document.createElement('div');
    optsRow.className = 'panel-row';

    const roleSelect = document.createElement('select');
    roleSelect.className = 'vtt-select';
    roleSelect.style.width = '110px';
    roleSelect.innerHTML = `
      <option value="player">player</option>
      <option value="gm">gm</option>
    `;

    const adminCheckLabel = document.createElement('label');
    adminCheckLabel.className = 'panel-row';
    const adminCheck = document.createElement('input');
    adminCheck.type = 'checkbox';
    const adminCheckText = document.createElement('span');
    adminCheckText.className = 'panel-label';
    adminCheckText.textContent = 'Admin';
    adminCheckLabel.append(adminCheck, adminCheckText);

    const createBtn = document.createElement('button');
    createBtn.type = 'submit';
    createBtn.className = 'mini-btn';
    createBtn.textContent = 'Create User';

    optsRow.append(roleSelect, adminCheckLabel, createBtn);

    const errEl = document.createElement('div');
    errEl.className = 'vtt-status-text error';

    createForm.append(row1, optsRow, errEl);
    createForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.textContent = '';
      try {
        await api.createAdminUser({
          username: uInput.value,
          displayName: dInput.value,
          password: pInput.value,
          role: roleSelect.value as UserRole,
          isAdmin: adminCheck.checked,
        });
        uInput.value = '';
        dInput.value = '';
        pInput.value = '';
        adminCheck.checked = false;
        await refreshLobby();
      } catch (err) {
        errEl.textContent = (err as Error).message;
      }
    });

    body.appendChild(createForm);

    const userList = document.createElement('div');
    userList.className = 'vtt-list';

    try {
      const { users } = await api.listAdminUsers();
      for (const u of users) {
        const item = document.createElement('div');
        item.className = 'lobby-subcard';

        const topRow = document.createElement('div');
        topRow.className = 'panel-row';

        const info = document.createElement('span');
        const flags: string[] = [u.role];
        if (u.isAdmin) flags.push('admin');
        info.textContent = `${u.displayName} (${u.username}) [${flags.join(', ')}]`;
        topRow.appendChild(info);

        const actions = document.createElement('div');
        actions.className = 'panel-row';

        // Manual password reset for any user
        const resetInput = document.createElement('input');
        resetInput.type = 'password';
        resetInput.className = 'vtt-input';
        resetInput.style.width = '100px';

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'mini-btn';
        resetBtn.textContent = 'Reset PW';
        resetBtn.addEventListener('click', async () => {
          const nextPw = resetInput.value;
          if (nextPw.length < 3) return;
          resetInput.value = '';
          await api.updateAdminUser(u.id, { password: nextPw });
          resetBtn.textContent = 'Saved';
          setTimeout(() => {
            resetBtn.textContent = 'Reset PW';
          }, 1200);
        });

        actions.append(resetInput, resetBtn);

        if (u.id !== currentUser?.id) {
          const delBtn = createDangerXButton();
          delBtn.addEventListener('click', async () => {
            if (!window.confirm(`Delete user "${u.username}"?`)) return;
            await api.deleteAdminUser(u.id);
            await refreshLobby();
          });
          actions.appendChild(delBtn);
        }

        topRow.appendChild(actions);
        item.appendChild(topRow);

        // List campaigns user is part of under user
        const assigned = u.campaigns ?? [];
        if (assigned.length > 0) {
          const campChips = document.createElement('div');
          campChips.className = 'lobby-member-chips';
          for (const uc of assigned) {
            const chip = document.createElement('div');
            chip.className = 'lobby-member-chip';

            const cText = document.createElement('span');
            cText.textContent = `${uc.campaignName} (${uc.role})`;
            chip.appendChild(cText);

            if (u.id !== currentUser?.id) {
              const remBtn = createDangerXButton();
              remBtn.addEventListener('click', async () => {
                await api.removeCampaignMember(uc.campaignId, u.id);
                await refreshLobby();
              });
              chip.appendChild(remBtn);
            }

            campChips.appendChild(chip);
          }
          item.appendChild(campChips);
        }

        userList.appendChild(item);
      }
    } catch {
      userList.textContent = 'Could not load users.';
    }

    body.appendChild(userList);
  }

  let vaultCategoryFilter: 'all' | CharacterCategory = 'all';

  async function renderCharacterVault(
    campaigns: CampaignSummary[]
  ): Promise<void> {
    const body = vaultAcc.body;
    body.textContent = '';

    const isGmOrAdmin =
      Boolean(currentUser?.isAdmin) || currentUser?.role === 'gm';

    // Hero Lab Import Row
    const importRow = document.createElement('div');
    importRow.className = 'panel-row';
    importRow.style.flexWrap = 'wrap';
    importRow.style.gap = '6px';

    const hlInput = document.createElement('input');
    hlInput.type = 'file';
    hlInput.accept = '.por,.xml';
    hlInput.multiple = true;
    hlInput.style.display = 'none';

    const importCatSel = document.createElement('select');
    importCatSel.className = 'vtt-select';
    importCatSel.style.width = '88px';
    const catOpts: Array<[CharacterCategory, string]> = isGmOrAdmin
      ? [
          ['pc', 'As PC'],
          ['npc', 'As NPC'],
        ]
      : [['pc', 'As PC']];
    for (const [v, l] of catOpts) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      importCatSel.appendChild(o);
    }

    const importCampSel = document.createElement('select');
    importCampSel.className = 'vtt-select';
    importCampSel.style.width = '180px';
    const lobbyOnlyOpt = document.createElement('option');
    lobbyOnlyOpt.value = '';
    lobbyOnlyOpt.textContent = 'Save to: Lobby Vault Only';
    importCampSel.appendChild(lobbyOnlyOpt);
    for (const c of campaigns) {
      const o = document.createElement('option');
      o.value = String(c.id);
      o.textContent = `Lobby + ${c.name}`;
      importCampSel.appendChild(o);
    }

    const createWizBtn = document.createElement('button');
    createWizBtn.type = 'button';
    createWizBtn.className = 'vtt-bar-btn active';
    createWizBtn.textContent = '+ Create Character (Wizard)';
    createWizBtn.addEventListener('click', () => {
      openCharacterWizard({
        mode: 'create',
        campaigns,
        defaultCampaignId: importCampSel.value ? Number(importCampSel.value) : null,
        onSaved: () => {
          void renderCharacterVault(campaigns);
        },
      });
    });

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'vtt-bar-btn';
    importBtn.textContent = 'Import Hero Lab (.por / .xml)';
    importBtn.addEventListener('click', () => hlInput.click());

    const importStatus = document.createElement('span');
    importStatus.className = 'vtt-status-text';

    hlInput.addEventListener('change', async () => {
      const files = Array.from(hlInput.files ?? []);
      hlInput.value = '';
      if (files.length === 0) return;
      importBtn.disabled = true;
      importStatus.textContent = `Importing ${files.length} file(s)...`;
      let totalImported = 0;
      const errors: string[] = [];
      const targetCat = importCatSel.value as CharacterCategory;
      const targetCampId = importCampSel.value
        ? Number(importCampSel.value)
        : null;
      for (const f of files) {
        try {
          const res = await api.importHeroLabFile(f, {
            category: targetCat,
            campaignId: targetCampId,
            includeMinions: true,
          });
          totalImported += res.importedCount;
        } catch (err) {
          errors.push(
            `${f.name}: ${err instanceof Error ? err.message : 'failed'}`
          );
        }
      }
      importBtn.disabled = false;
      importStatus.textContent =
        errors.length > 0
          ? `Imported ${totalImported}; errors: ${errors.join('; ')}`
          : `Imported ${totalImported} character(s) from Hero Lab.`;
      await renderCharacterVault(campaigns);
    });

    importRow.append(
      hlInput,
      createWizBtn,
      importBtn,
      importCatSel,
      importCampSel,
      importStatus
    );
    body.appendChild(importRow);

    // Filter Row
    const filterRow = document.createElement('div');
    filterRow.className = 'panel-row';
    filterRow.style.gap = '6px';
    for (const [key, label] of [
      ['all', 'All'],
      ['pc', 'PCs'],
      ['npc', 'NPCs'],
    ] as const) {
      const fb = document.createElement('button');
      fb.type = 'button';
      fb.className = 'mini-btn';
      if (vaultCategoryFilter === key) fb.classList.add('active');
      fb.textContent = label;
      fb.addEventListener('click', () => {
        vaultCategoryFilter = key;
        void renderCharacterVault(campaigns);
      });
      filterRow.appendChild(fb);
    }
    body.appendChild(filterRow);

    const listEl = document.createElement('div');
    listEl.className = 'vtt-list';

    try {
      const { characters } = await api.listCharacters('vault');
      const filtered: Pf1eCharacter[] =
        vaultCategoryFilter === 'all'
          ? characters
          : characters.filter((c) => c.category === vaultCategoryFilter);

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'vtt-status-text';
        empty.textContent = 'No characters in vault yet. Import a Hero Lab .por/.xml file above.';
        listEl.appendChild(empty);
      } else {
        for (const ch of filtered) {
          const card = document.createElement('div');
          card.className = 'lobby-subcard';

          const topRow = document.createElement('div');
          topRow.className = 'panel-row';
          topRow.style.justifyContent = 'space-between';
          topRow.style.flexWrap = 'wrap';

          const left = document.createElement('div');
          left.className = 'panel-row';
          left.style.gap = '8px';

          if (ch.avatarUrl) {
            const img = document.createElement('img');
            img.src = ch.avatarUrl;
            img.alt = ch.name;
            img.style.width = '28px';
            img.style.height = '28px';
            img.style.borderRadius = '50%';
            img.style.objectFit = 'cover';
            img.style.border = '1px solid var(--border-gold)';
            left.appendChild(img);
          }

          const titleWrap = document.createElement('div');
          const lvl = (ch.classes ?? []).reduce((s, cl) => s + (cl.level || 0), 0);
          const classStr =
            (ch.classes ?? []).map((cl) => `${cl.name} ${cl.level}`).join(' / ') ||
            (ch.cr ? `CR ${ch.cr}` : `Lvl ${lvl}`);
          const nameEl = document.createElement('strong');
          nameEl.style.color = 'var(--text-main)';
          nameEl.textContent = ch.name;
          const metaEl = document.createElement('span');
          metaEl.style.marginLeft = '8px';
          metaEl.style.color = 'var(--text-muted)';
          metaEl.textContent = `${ch.race || ''} ${classStr}`.trim();
          titleWrap.append(nameEl, metaEl);

          const catBadge = document.createElement('span');
          catBadge.className = 'vtt-badge';
          catBadge.textContent = ch.category.toUpperCase();

          left.append(titleWrap, catBadge);

          const actions = document.createElement('div');
          actions.className = 'panel-row';
          actions.style.gap = '6px';

          if (campaigns.length > 0) {
            const cSel = document.createElement('select');
            cSel.className = 'vtt-select';
            cSel.style.width = '150px';
            for (const c of campaigns) {
              const o = document.createElement('option');
              o.value = String(c.id);
              o.textContent = c.name;
              cSel.appendChild(o);
            }
            const rSel = document.createElement('select');
            rSel.className = 'vtt-select';
            rSel.style.width = '76px';
            for (const [v, l] of catOpts) {
              const o = document.createElement('option');
              o.value = v;
              o.textContent = l.replace('As ', '');
              rSel.appendChild(o);
            }
            rSel.value = isGmOrAdmin ? ch.category : 'pc';

            const linkBtn = document.createElement('button');
            linkBtn.type = 'button';
            linkBtn.className = 'mini-btn';
            linkBtn.textContent = 'Link';
            linkBtn.title = 'Link to campaign (edits sync back to Lobby Vault)';
            linkBtn.addEventListener('click', async () => {
              const cid = Number(cSel.value);
              if (!cid) return;
              await api.linkCharacterToCampaign(
                ch.id,
                cid,
                rSel.value as CharacterCategory
              );
              await renderCharacterVault(campaigns);
            });
            actions.append(cSel, rSel, linkBtn);
          }

          const editWizBtn = document.createElement('button');
          editWizBtn.type = 'button';
          editWizBtn.className = 'mini-btn';
          editWizBtn.textContent = 'Edit';
          editWizBtn.title = 'Open Character Editor Wizard';
          editWizBtn.addEventListener('click', () => {
            openCharacterWizard({
              mode: 'edit',
              initialChar: ch,
              campaigns,
              onSaved: () => {
                void renderCharacterVault(campaigns);
              },
            });
          });
          actions.appendChild(editWizBtn);

          const saveAsBtn = document.createElement('button');
          saveAsBtn.type = 'button';
          saveAsBtn.className = 'mini-btn';
          saveAsBtn.textContent = 'Save As';
          saveAsBtn.title = 'Clone into an independent copy';
          saveAsBtn.addEventListener('click', async () => {
            const nextName = window.prompt(
              'Save independent copy as:',
              `${ch.name} (Copy)`
            );
            if (!nextName || !nextName.trim()) return;
            await api.cloneCharacter(ch.id, {
              name: nextName.trim(),
              category: ch.category,
              campaignId: null,
            });
            await renderCharacterVault(campaigns);
          });
          actions.appendChild(saveAsBtn);

          if (isGmOrAdmin || ch.ownerId === currentUser?.id) {
            const delBtn = createDangerXButton();
            delBtn.title = 'Delete from Vault and all campaigns';
            delBtn.addEventListener('click', async () => {
              if (!window.confirm(`Delete "${ch.name}" from the Vault?`)) return;
              await api.deleteCharacter(ch.id);
              await renderCharacterVault(campaigns);
            });
            actions.appendChild(delBtn);
          }

          topRow.append(left, actions);
          card.appendChild(topRow);

          const linked = ch.campaigns ?? [];
          if (linked.length > 0) {
            const chips = document.createElement('div');
            chips.className = 'lobby-member-chips';
            for (const lc of linked) {
              const chip = document.createElement('div');
              chip.className = 'lobby-member-chip';
              const txt = document.createElement('span');
              txt.textContent = `${lc.campaignName} (${lc.category.toUpperCase()})`;
              chip.appendChild(txt);
              const unBtn = createDangerXButton();
              unBtn.title = 'Unlink from this campaign (keeps in Lobby Vault)';
              unBtn.addEventListener('click', async () => {
                await api.unlinkCharacterFromCampaign(ch.id, lc.campaignId);
                await renderCharacterVault(campaigns);
              });
              chip.appendChild(unBtn);
              chips.appendChild(chip);
            }
            card.appendChild(chips);
          }

          listEl.appendChild(card);
        }
      }
    } catch {
      listEl.textContent = 'Could not load Character Vault.';
    }

    body.appendChild(listEl);
  }

  async function refreshLobby(): Promise<void> {
    if (!currentUser) return;
    userTitle.textContent = `${currentUser.displayName} (${currentUser.username})`;
    const { campaigns, canCreateCampaign } = await api.listCampaigns();
    await renderCampaigns(campaigns, canCreateCampaign);
    await renderCharacterVault(campaigns);
    await renderUserManagement();
  }

  return {
    show: async (user: User) => {
      currentUser = user;
      selectedThemeColor = getSavedThemeColor(user.id);
      applyThemeColor(selectedThemeColor, user.id);
      paletteBox.style.display = 'none';
      syncThemePaletteUI();
      campaignsAcc.setOpen(true);
      userMgmtAcc.setOpen(false);
      overlay.style.display = 'flex';
      await refreshLobby();
    },
    hide: () => {
      closeAllCharacterWizards();
      overlay.style.display = 'none';
    },
  };
}
