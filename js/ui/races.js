import { DEFAULT_RACE_ID } from '../config.js';
import {
  state,
  persistRaces,
  switchActiveRaceState,
  removeRaceLocalCache
} from '../state.js';
import { escapeHtml, fmtRaceDate, norm } from '../utils.js';
import { gasPost, syncFromSheet } from '../api.js';
import { showToast } from './toast.js';
import { reloadStopwatchForActiveRace } from './cronometro.js';

export function renderRaceSelector() {
  const select = document.getElementById('header-race-select');
  if (select) {
    const races = state.races.length
      ? state.races
      : [{ id: DEFAULT_RACE_ID, name: 'Carrera principal', date: '' }];
    select.innerHTML = races
      .map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name || 'Carrera')}</option>`)
      .join('');
    if (races.some(r => r.id === state.activeRaceId)) {
      select.value = state.activeRaceId;
    } else {
      select.value = races[0].id;
    }
  }

  const listWrap = document.getElementById('races-list-wrap');
  if (!listWrap) return;

  const races = state.races.length
    ? state.races
    : [{ id: DEFAULT_RACE_ID, name: 'Carrera principal', date: '' }];

  listWrap.innerHTML = races
    .map(r => {
      const isActive = r.id === state.activeRaceId;
      const safeId = escapeHtml(r.id);
      const dateStr = r.date ? fmtRaceDate(r.date) : 'Sin fecha';
      return `
        <div class="race-item-row ${isActive ? 'active' : ''}">
          <div class="race-item-info">
            <div class="race-item-name">
              ${escapeHtml(r.name || 'Carrera')}
              ${isActive ? '<span class="race-active-pill">Activa</span>' : ''}
            </div>
            <div class="race-item-meta">${escapeHtml(dateStr)}</div>
          </div>
          <div class="race-item-actions">
            ${!isActive ? `<button type="button" class="btn btn-sm btn-primary" data-action="select-race" data-race-id="${safeId}">Abrir</button>` : ''}
            ${r.id !== DEFAULT_RACE_ID ? `<button type="button" class="btn btn-sm btn-red" data-action="delete-race" data-race-id="${safeId}">Eliminar</button>` : ''}
          </div>
        </div>
      `;
    })
    .join('');
}

export async function selectRace(raceId, { onSwitched } = {}) {
  const targetId = norm(raceId) || DEFAULT_RACE_ID;
  if (targetId === state.activeRaceId) return;

  switchActiveRaceState(targetId);
  reloadStopwatchForActiveRace();
  renderRaceSelector();
  if (onSwitched) onSwitched();

  const raceMeta = state.races.find(r => r.id === targetId);
  showToast(`Carrera activa: ${raceMeta ? raceMeta.name : targetId}`);

  if (state.gasUrl) {
    await syncFromSheet(true, true);
    renderRaceSelector();
    if (onSwitched) onSwitched();
  }
}

export function openNewRaceModal() {
  const backdrop = document.getElementById('new-race-modal');
  if (!backdrop) return;
  const nameInput = document.getElementById('nr-name');
  const dateInput = document.getElementById('nr-date');
  if (nameInput) nameInput.value = '';
  if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
  backdrop.classList.add('open');
  setTimeout(() => {
    if (nameInput) nameInput.focus();
  }, 30);
}

export function closeNewRaceModal() {
  const backdrop = document.getElementById('new-race-modal');
  if (backdrop) backdrop.classList.remove('open');
}

export async function createNewRaceFromModal({ onSwitched } = {}) {
  const name = norm(document.getElementById('nr-name').value);
  const date = norm(document.getElementById('nr-date').value);
  if (!name) {
    showToast('Escribe un nombre para la nueva carrera', true);
    document.getElementById('nr-name').focus();
    return;
  }

  let createdRace = null;
  if (state.gasUrl) {
    try {
      const resp = await gasPost({ action: 'createRace', name, date });
      createdRace = resp.race;
      if (Array.isArray(resp.races) && resp.races.length) {
        state.races = resp.races;
      } else if (createdRace) {
        state.races.push(createdRace);
      }
      persistRaces();
    } catch (err) {
      if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
        showToast('Actualiza CodigoAppsScript.gs en tu Google Sheet (Nueva versión v5) para guardar varias carreras en la nube.', true);
        return;
      }
      showToast('No se pudo crear la carrera: ' + err.message, true);
      return;
    }
  } else {
    createdRace = {
      id: 'local_' + Date.now().toString(36),
      name,
      date,
      created_at: new Date().toISOString()
    };
    state.races.push(createdRace);
    persistRaces();
  }

  closeNewRaceModal();
  if (createdRace) {
    await selectRace(createdRace.id, { onSwitched });
    showToast(`✓ Carrera "${createdRace.name}" creada y lista para cargar participantes`);
  }
}

export async function deleteRaceById(raceId, { onSwitched } = {}) {
  if (!raceId || raceId === DEFAULT_RACE_ID) return;
  const race = state.races.find(r => r.id === raceId);
  const label = race ? race.name : raceId;
  if (!confirm(`¿Eliminar permanentemente la carrera "${label}" y sus pestañas en Google Sheets? Esta acción no se puede deshacer.`)) {
    return;
  }

  if (state.gasUrl) {
    try {
      const resp = await gasPost({ action: 'deleteRace', raceId });
      if (Array.isArray(resp.races) && resp.races.length) {
        state.races = resp.races;
      } else {
        state.races = state.races.filter(r => r.id !== raceId);
      }
      persistRaces();
    } catch (err) {
      showToast('No se pudo eliminar la carrera: ' + err.message, true);
      return;
    }
  } else {
    state.races = state.races.filter(r => r.id !== raceId);
    persistRaces();
  }

  removeRaceLocalCache(raceId);
  if (state.activeRaceId === raceId) {
    await selectRace(DEFAULT_RACE_ID, { onSwitched });
  } else {
    renderRaceSelector();
  }
  showToast(`Carrera "${label}" eliminada`);
}
