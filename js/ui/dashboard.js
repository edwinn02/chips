import { state } from '../state.js';
import { fmtDate } from '../utils.js';

export function renderDashboard() {
  const total = state.runners.length;
  const counts = { entregado: 0, devuelto: 0 };
  let noRetiradoCount = 0;

  for (const r of state.runners) {
    if (r.status === 'entregado') counts.entregado++;
    else if (r.status === 'devuelto') counts.devuelto++;
    else noRetiradoCount++;
  }

  document.getElementById('stat-total').textContent = total;
  document.getElementById('stat-entregado').textContent = counts.entregado + counts.devuelto;
  document.getElementById('stat-no_retirado').textContent = noRetiradoCount;
  document.getElementById('stat-devuelto').textContent = counts.devuelto;
  document.getElementById('stat-sin-devolver').textContent = counts.entregado;

  const pct = n => (total ? Math.round((n / total) * 100) + '% del total' : '0% del total');
  document.getElementById('stat-entregado-pct').textContent = pct(counts.entregado + counts.devuelto);
  document.getElementById('stat-no_retirado-pct').textContent = pct(noRetiradoCount);

  const emptyWrap = document.getElementById('dashboard-empty-wrap');
  const emptyTitle = document.getElementById('dashboard-empty-title');
  const emptyText = document.getElementById('dashboard-empty-text');

  if (!state.gasUrl) {
    emptyWrap.style.display = 'block';
    emptyTitle.textContent = 'Aún no conectas la base de datos';
    emptyText.textContent = 'Ve a Configuración y pega la URL de tu Google Apps Script.';
  } else {
    emptyWrap.style.display = total ? 'none' : 'block';
    emptyTitle.textContent = 'Aún no hay corredores cargados';
    emptyText.textContent = 'Ve a Configuración e importa el Excel de la carrera para empezar.';
  }
}

export function renderConfigStats() {
  document.getElementById('cfg-total').textContent = state.runners.length;
  document.getElementById('cfg-last').textContent = fmtDate(state.lastSync);

  const stats = state.raceConfig.eventStats;
  document.getElementById('cfg-stat-baseline').textContent = stats ? stats.baselineTotal : '—';
  document.getElementById('cfg-stat-new').textContent = stats ? stats.newRegistrations : '—';
  document.getElementById('cfg-stat-mods').textContent = stats ? stats.modifications : '—';
}
