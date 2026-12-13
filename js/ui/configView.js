import { state, persistRunnersAndConfig } from '../state.js';
import { escapeHtml, cssSafe } from '../utils.js';
import { sanitizeTime, timeStrToMs } from '../timing.js';
import { submitOperation } from '../api.js';
import { showToast } from './toast.js';

export function getUniqueHeats() {
  const set = new Set();
  state.runners.forEach(r => {
    if (r.item) set.add(r.item);
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export function populateHeatConfigUI() {
  const nameInput = document.getElementById('race-name-input');
  const dateInput = document.getElementById('race-date-input');
  const lapsChk = document.getElementById('toggle-laps-config');
  if (nameInput) nameInput.value = state.raceConfig.raceName || '';
  if (dateInput) dateInput.value = state.raceConfig.raceDate || '';
  if (lapsChk) lapsChk.checked = !!state.raceConfig.lapsEnabled;

  const heats = getUniqueHeats();
  const list = document.getElementById('heat-config-list');
  if (!list) return;

  if (!heats.length) {
    list.innerHTML = `<p class="search-hint">Importa el Excel o agrega corredores para detectar los heats/parejas.</p>`;
    return;
  }

  const heatStartTimes = state.raceConfig.heatStartTimes || {};
  list.innerHTML = heats
    .map(heat => {
      const count = state.runners.filter(r => r.item === heat).length;
      const val = heatStartTimes[heat] || '';
      return `
        <div class="heat-row">
          <div class="heat-name mono">${escapeHtml(heat)}</div>
          <div class="heat-count">${count} corredor${count === 1 ? '' : 'es'}</div>
          <input type="text" class="time-text-input" id="heat-time-${cssSafe(heat)}" value="${escapeHtml(val)}" placeholder="HH:MM:SS.cc" autocomplete="off">
        </div>
      `;
    })
    .join('');
}

export async function saveHeatConfig({ onAfterSave } = {}) {
  const raceName = document.getElementById('race-name-input').value.trim();
  const raceDate = document.getElementById('race-date-input').value;
  const heats = getUniqueHeats();
  const heatStartTimes = {};

  for (const heat of heats) {
    const el = document.getElementById('heat-time-' + cssSafe(heat));
    if (el && el.value.trim()) {
      const clean = sanitizeTime(el.value.trim());
      if (timeStrToMs(clean) === null) {
        showToast(`Hora inválida en heat "${heat}". Usa formato HH:MM:SS o HH:MM:SS.cc`, true);
        return;
      }
      heatStartTimes[heat] = clean;
      el.value = clean;
    }
  }

  state.raceConfig = {
    ...state.raceConfig,
    raceName,
    raceDate,
    heatStartTimes
  };
  persistRunnersAndConfig();
  if (onAfterSave) onAfterSave();

  if (state.gasUrl) {
    await submitOperation(
      'setConfig',
      {
        raceName,
        raceDate,
        heatStartTimes,
        lapsEnabled: !!state.raceConfig.lapsEnabled
      },
      { description: 'Configuración de la carrera' }
    );
  }
  showToast('Configuración guardada; resultados recalculados');
}
