import { api } from '../api';
import { draw, invalidateLosCache } from '../renderer';
import {
  campaignUsers,
  getTokenControlSummary,
  isPcToken,
} from '../state';
import { sendSyncAction } from '../sync';
import type { Token, User } from '../types';

let usersLoadingPromise: Promise<User[]> | null = null;

export async function refreshCampaignUsers(): Promise<User[]> {
  if (usersLoadingPromise) return usersLoadingPromise;
  usersLoadingPromise = api
    .listUsers()
    .then(({ users }) => {
      campaignUsers.length = 0;
      campaignUsers.push(...users);
      return campaignUsers;
    })
    .catch(() => campaignUsers)
    .finally(() => {
      usersLoadingPromise = null;
    });
  return usersLoadingPromise;
}

export function getCampaignPlayers(): User[] {
  return campaignUsers.filter((u) => u.role !== 'gm');
}

export function applyTokenControl(
  token: Token,
  controlledBy: number[] | null,
  onChanged?: () => void
): void {
  if (controlledBy === null) {
    delete token.controlledBy;
  } else {
    token.controlledBy = [...controlledBy];
  }
  sendSyncAction({
    action: 'token:control',
    id: token.id,
    controlledBy,
  });
  invalidateLosCache();
  onChanged?.();
  draw();
}

export function formatTokenControlButtonLabel(token: Token): string {
  const summary = getTokenControlSummary(token);
  if (summary === 'Default') return 'Control';
  return `Control: ${summary}`;
}

export function renderTokenControlPicker(
  container: HTMLElement,
  token: Token,
  onChanged?: () => void
): void {
  const render = () => {
    container.textContent = '';

    const isExplicit = Array.isArray(token.controlledBy);
    const assignedIds = isExplicit ? token.controlledBy! : [];
    const players = getCampaignPlayers();

    const header = document.createElement('div');
    header.className = 'token-control-header';
    const modeDesc = !isExplicit
      ? isPcToken(token)
        ? 'Default (PC / All Players)'
        : 'Default (GM Only)'
      : assignedIds.length === 0
        ? 'GM Only'
        : `Assigned (${assignedIds.length})`;
    header.textContent = `Control: ${modeDesc}`;
    container.appendChild(header);

    const quickRow = document.createElement('div');
    quickRow.className = 'token-control-quick-row';

    const defaultBtn = document.createElement('button');
    defaultBtn.type = 'button';
    defaultBtn.className = 'mini-btn';
    if (!isExplicit) defaultBtn.classList.add('active');
    defaultBtn.textContent = 'Default';
    defaultBtn.title = 'Use default control rules (PCs for players, NPCs/Mobs for GM)';
    defaultBtn.addEventListener('click', () => {
      applyTokenControl(token, null, () => {
        render();
        onChanged?.();
      });
    });

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'mini-btn';
    const allPlayerIds = players.map((p) => p.id);
    const isAllSelected =
      isExplicit &&
      allPlayerIds.length > 0 &&
      allPlayerIds.every((id) => assignedIds.includes(id));
    if (isAllSelected) allBtn.classList.add('active');
    allBtn.textContent = 'All Players';
    allBtn.disabled = allPlayerIds.length === 0;
    allBtn.title =
      allPlayerIds.length === 0
        ? 'No players in this campaign'
        : 'Grant control to all players in this campaign';
    allBtn.addEventListener('click', () => {
      if (allPlayerIds.length === 0) return;
      applyTokenControl(token, allPlayerIds, () => {
        render();
        onChanged?.();
      });
    });

    const gmOnlyBtn = document.createElement('button');
    gmOnlyBtn.type = 'button';
    gmOnlyBtn.className = 'mini-btn';
    if (isExplicit && assignedIds.length === 0) gmOnlyBtn.classList.add('active');
    gmOnlyBtn.textContent = 'GM Only';
    gmOnlyBtn.title = 'Restrict control to GM only';
    gmOnlyBtn.addEventListener('click', () => {
      applyTokenControl(token, [], () => {
        render();
        onChanged?.();
      });
    });

    quickRow.append(defaultBtn, allBtn, gmOnlyBtn);
    container.appendChild(quickRow);

    const list = document.createElement('div');
    list.className = 'token-control-list';

    if (players.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'token-control-empty';
      empty.textContent = 'No players in this campaign yet.';
      list.appendChild(empty);
    } else {
      for (const player of players) {
        const row = document.createElement('label');
        row.className = 'token-control-player-row';

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = assignedIds.includes(player.id);
        chk.addEventListener('change', () => {
          const nextSet = new Set<number>(assignedIds);
          if (chk.checked) {
            nextSet.add(player.id);
          } else {
            nextSet.delete(player.id);
          }
          applyTokenControl(token, Array.from(nextSet), () => {
            render();
            onChanged?.();
          });
        });

        const nameSpan = document.createElement('span');
        nameSpan.className = 'token-control-player-name';
        nameSpan.textContent = player.displayName || player.username;

        const userSpan = document.createElement('span');
        userSpan.className = 'token-control-player-user';
        userSpan.textContent = `@${player.username}`;

        row.append(chk, nameSpan, userSpan);
        list.appendChild(row);
      }
    }

    container.appendChild(list);
  };

  render();

  if (campaignUsers.length === 0) {
    void refreshCampaignUsers().then(() => {
      if (container.isConnected) {
        render();
      }
    });
  }
}
