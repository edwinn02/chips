import { state } from '../state.js';
import { escapeHtml, fmtDate } from '../utils.js';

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

  const barDev = document.getElementById('bar-seg-devuelto');
  const barEnt = document.getElementById('bar-seg-entregado');
  const barPen = document.getElementById('bar-seg-pendiente');
  const barLbl = document.getElementById('bar-legend-pct');
  if (barDev && barEnt && barPen) {
    if (total > 0) {
      barDev.style.width = ((counts.devuelto / total) * 100).toFixed(2) + '%';
      barEnt.style.width = ((counts.entregado / total) * 100).toFixed(2) + '%';
      barPen.style.width = ((noRetiradoCount / total) * 100).toFixed(2) + '%';
    } else {
      barDev.style.width = '0%';
      barEnt.style.width = '0%';
      barPen.style.width = '0%';
    }
  }
  if (barLbl) {
    const pickedPct = total ? Math.round(((counts.entregado + counts.devuelto) / total) * 100) : 0;
    barLbl.textContent = `${pickedPct}% retirado`;
  }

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

  renderDashboardHeatsSummary();
}

function renderDashboardHeatsSummary() {
  const wrap = document.getElementById('dashboard-heats-wrap');
  const meta = document.getElementById('dashboard-heats-meta');
  if (!wrap) return;

  if (!state.runners.length) {
    if (meta) meta.textContent = 'Guía rápida de inicio';
    wrap.innerHTML = `
      <div class="setup-steps-grid">
        <div class="setup-step">
          <div class="setup-step-num mono">01</div>
          <div class="setup-step-title">Conectar hoja de cálculo</div>
          <p>Pega la URL <code>/exec</code> de tu Google Apps Script en Configuración para sincronizar en tiempo real entre dispositivos.</p>
        </div>
        <div class="setup-step">
          <div class="setup-step-num mono">02</div>
          <div class="setup-step-title">Cargar lista de corredores</div>
          <p>Importa el archivo Excel con dorsales, nombres, pruebas y EPC, o registra corredores manualmente desde Entrega.</p>
        </div>
        <div class="setup-step">
          <div class="setup-step-num mono">03</div>
          <div class="setup-step-title">Entregar y cronometrar</div>
          <p>Controla la entrega y devolución de chips en mesa, o usa el Cronómetro por rondas y Llegadas con soporte offline.</p>
        </div>
      </div>
    `;
    return;
  }

  const byHeat = new Map();
  for (const r of state.runners) {
    const key = r.item || 'Sin heat';
    if (!byHeat.has(key)) {
      byHeat.set(key, { name: key, total: 0, delivered: 0, returned: 0 });
    }
    const rec = byHeat.get(key);
    rec.total++;
    if (r.status === 'entregado') rec.delivered++;
    else if (r.status === 'devuelto') {
      rec.delivered++;
      rec.returned++;
    }
  }

  const heats = Array.from(byHeat.values()).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true })
  );
  if (meta) {
    meta.textContent = `${heats.length} prueba${heats.length === 1 ? '' : 's'} · ${state.runners.length} inscritos`;
  }

  wrap.innerHTML = `
    <div class="table-scroll">
      <table class="results-table">
        <thead>
          <tr>
            <th>Prueba / Heat</th>
            <th class="num-col">Inscritos</th>
            <th class="num-col">Retiraron chip</th>
            <th class="num-col">Devueltos</th>
            <th class="num-col">Avance</th>
          </tr>
        </thead>
        <tbody>
          ${heats
            .map(h => {
              const pctVal = h.total ? Math.round((h.delivered / h.total) * 100) : 0;
              return `
                <tr>
                  <td><strong>${escapeHtml(h.name)}</strong></td>
                  <td class="num-col">${h.total}</td>
                  <td class="num-col">${h.delivered}</td>
                  <td class="num-col">${h.returned}</td>
                  <td class="num-col mono">${pctVal}%</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function renderConfigStats() {
  document.getElementById('cfg-total').textContent = state.runners.length;
  document.getElementById('cfg-last').textContent = fmtDate(state.lastSync);

  const stats = state.raceConfig.eventStats;
  document.getElementById('cfg-stat-baseline').textContent = stats ? stats.baselineTotal : '—';
  document.getElementById('cfg-stat-new').textContent = stats ? stats.newRegistrations : '—';
  document.getElementById('cfg-stat-mods').textContent = stats ? stats.modifications : '—';
}
