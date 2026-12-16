import { state } from '../state.js';
import { escapeHtml, fullName } from '../utils.js';
import { computeResults, getRunnerLapSplits, getCheckpointElapsedMs, msToClock } from '../timing.js';
import { getUniqueHeats } from './configView.js';

export function getUniqueCategories() {
  const set = new Set();
  state.runners.forEach(r => {
    if (r.age_group) set.add(r.age_group);
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export function getUniqueTeams() {
  const set = new Set();
  state.runners.forEach(r => {
    if (r.team) set.add(r.team);
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export function populateResultsCategorySelect() {
  const heatSel = document.getElementById('results-heat-select');
  if (heatSel) {
    const heatCurr = heatSel.value;
    const heats = getUniqueHeats();
    heatSel.innerHTML =
      `<option value="all">Todos los heats</option>` +
      heats.map(h => `<option value="${escapeHtml(h)}">${escapeHtml(h)}</option>`).join('');
    if (heats.includes(heatCurr) || heatCurr === 'all') heatSel.value = heatCurr;
  }

  const sel = document.getElementById('results-category-select');
  if (sel) {
    const current = sel.value;
    const cats = getUniqueCategories();
    sel.innerHTML =
      `<option value="all">Todas las categorías</option><option value="absoluto">Absoluto (General)</option>` +
      cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (cats.includes(current) || current === 'all' || current === 'absoluto') sel.value = current;
  }

  const teamSel = document.getElementById('results-team-select');
  if (teamSel) {
    const teamCurr = teamSel.value;
    const teams = getUniqueTeams();
    teamSel.innerHTML =
      `<option value="all">Todos los equipos</option>` +
      teams.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
    if (teams.includes(teamCurr) || teamCurr === 'all') teamSel.value = teamCurr;
  }
}

export function renderResults() {
  const wrap = document.getElementById('results-table-wrap');
  const pendingWrap = document.getElementById('results-pending-wrap');
  if (!wrap || !pendingWrap) return;

  if (!state.gasUrl && !state.runners.length) {
    wrap.innerHTML = '';
    pendingWrap.innerHTML = `<div class="empty-state"><div class="display">Conecta la base de datos</div><p>Ve a Configuración y pega la URL de tu Google Apps Script (o agrega corredores manualmente).</p></div>`;
    return;
  }
  if (!state.runners.length) {
    wrap.innerHTML = '';
    pendingWrap.innerHTML = `<div class="empty-state"><div class="display">No hay corredores cargados</div><p>Importa el Excel desde Configuración o crea corredores desde Entrega.</p></div>`;
    return;
  }

  const heatFilter = document.getElementById('results-heat-select')?.value || 'all';
  const catFilter = document.getElementById('results-category-select')?.value || 'all';
  const genderFilter = document.getElementById('results-gender-select')?.value || 'all';
  const teamFilter = document.getElementById('results-team-select')?.value || 'all';
  const excludeOverall = !!document.getElementById('exclude-overall-chk')?.checked;

  const { filteredWithTime, filteredPending, hasMultiLaps } = computeResults(
    state.runners,
    state.raceConfig.heatStartTimes,
    {
      heatFilter,
      catFilter,
      genderFilter,
      teamFilter,
      excludeOverall,
      lapsMode: !!state.raceConfig.lapsEnabled
    }
  );

  if (!filteredWithTime.length) {
    wrap.innerHTML = `<div class="empty-state"><div class="display">Aún no hay tiempos calculados</div><p>Inicia la salida del heat y registra llegadas para ver posiciones al instante.</p></div>`;
  } else {
    const heatTimes = state.raceConfig.heatStartTimes || {};
    const hasCheckpointData = state.runners.some(r => !!r.checkpoint_time);
    const cpLabel = escapeHtml(state.raceConfig.checkpointName || 'Punto Control');
    const maxLaps = hasMultiLaps
      ? filteredWithTime.reduce((m, e) => Math.max(m, e.lapsCount || 0), 0)
      : 0;
    const lapHeaders = maxLaps > 0
      ? Array.from({ length: maxLaps }, (_, idx) => `<th>Vuelta ${idx + 1}</th>`).join('')
      : '';

    wrap.innerHTML = `
      <div class="table-scroll">
        <table class="results-table">
          <thead><tr>
            <th>Pos.</th><th>Dorsal</th><th>Nombre</th><th>Heat</th><th>Categoría</th><th>Género</th>${hasCheckpointData ? `<th>${cpLabel}</th>` : ''}${hasMultiLaps ? '<th>Vueltas</th>' : ''}${lapHeaders}<th>${hasMultiLaps ? 'Tiempo Total' : 'Tiempo'}</th>
          </tr></thead>
          <tbody>
            ${filteredWithTime
              .map((entry, i) => {
                const pos = i + 1;
                const medalClass = pos <= 3 ? ' medal-' + pos : '';
                const overallTag = entry.isOverall
                  ? ' <span style="font-size:10px; color:var(--text-dim);">(Absoluto)</span>'
                  : '';
                const penSec = Math.max(0, Number(entry.r.penalty_sec || 0) || 0);
                const penTag = penSec > 0
                  ? ` <span class="sw-pen-tag">+${penSec}s</span>`
                  : '';
                const cpCell = hasCheckpointData
                  ? (() => {
                      if (!entry.r.checkpoint_time) {
                        return `<td><span class="status-badge status-no_retirado">Sin PC</span></td>`;
                      }
                      const cpMs = getCheckpointElapsedMs(entry.r, heatTimes);
                      const cpVal = cpMs !== null && cpMs >= 0
                        ? msToClock(cpMs, true)
                        : escapeHtml(entry.r.checkpoint_time);
                      return `<td class="mono" style="color:var(--green); font-weight:500;">${cpVal}</td>`;
                    })()
                  : '';
                const splits = maxLaps > 0 ? getRunnerLapSplits(entry.r, heatTimes) : [];
                const lapCells = maxLaps > 0
                  ? Array.from({ length: maxLaps }, (_, idx) => {
                      const sp = splits[idx];
                      if (!sp) return `<td class="mono" style="color:var(--text-dim);">—</td>`;
                      const val = sp.splitMs !== null && sp.splitMs >= 0
                        ? msToClock(sp.splitMs, true)
                        : escapeHtml(sp.time);
                      return `<td class="mono">${val}</td>`;
                    }).join('')
                  : '';
                return `
                  <tr>
                    <td class="pos${medalClass}">${pos}</td>
                    <td class="mono">${escapeHtml(entry.r.bib)}</td>
                    <td>${escapeHtml(fullName(entry.r) || '(sin nombre)')}${overallTag}</td>
                    <td class="mono">${escapeHtml(entry.r.item || '—')}</td>
                    <td>${escapeHtml(entry.r.age_group || '—')}</td>
                    <td>${escapeHtml(entry.r.gender || '—')}</td>
                    ${cpCell}
                    ${hasMultiLaps ? `<td class="mono" style="font-weight:700;">${entry.lapsCount}</td>` : ''}
                    ${lapCells}
                    <td class="time">${msToClock(entry.elapsedMs, true)}${penTag}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  pendingWrap.innerHTML = filteredPending.length
    ? `<p class="search-hint" style="margin-top:16px;">${filteredPending.length} corredor(es) en este filtro aún sin tiempo calculado (falta llegada registrada o falta dar salida a su heat).</p>`
    : '';
}
