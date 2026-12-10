import { MAX_RENDER_UNFILTERED } from '../config.js';
import { state, persistRunnersAndConfig, countQueuedVersionBumps } from '../state.js';
import { escapeHtml, fullName, isNoRetirado, matchesRunnerSearch } from '../utils.js';
import { officialTimestamp } from '../timing.js';
import { submitOperation } from '../api.js';
import { showToast } from './toast.js';

function statusLabel(r) {
  if (r.status === 'entregado') return 'Entregado';
  if (r.status === 'devuelto') return 'Devuelto';
  return 'No retirado';
}

function badgeColorVar(r) {
  if (r.status === 'entregado') return 'var(--green)';
  if (r.status === 'devuelto') return 'var(--blue)';
  return 'var(--red)';
}

function statusClass(r) {
  if (r.status === 'entregado') return 'status-entregado';
  if (r.status === 'devuelto') return 'status-devuelto';
  return 'status-no_retirado';
}

function actionsForRunner(r) {
  const safeBib = escapeHtml(r.bib);
  const btns = [];
  if (isNoRetirado(r)) {
    btns.push(`<button class="btn btn-sm btn-green" data-action="set-status" data-bib="${safeBib}" data-status="entregado">Entregar chip</button>`);
  } else if (r.status === 'entregado') {
    btns.push(`<button class="btn btn-sm btn-blue" data-action="set-status" data-bib="${safeBib}" data-status="devuelto">Marcar devuelto</button>`);
    btns.push(`<button class="btn btn-sm btn-ghost" data-action="set-status" data-bib="${safeBib}" data-status="pendiente">Deshacer</button>`);
  } else if (r.status === 'devuelto') {
    btns.push(`<button class="btn btn-sm btn-ghost" data-action="set-status" data-bib="${safeBib}" data-status="entregado">Deshacer devolución</button>`);
  }
  btns.push(`<button class="btn btn-sm btn-ghost" data-action="edit-runner" data-bib="${safeBib}">Editar</button>`);
  return btns.join('');
}

export function renderRunnerList() {
  const list = document.getElementById('runner-list');
  if (!list) return;

  if (!state.gasUrl && !state.runners.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">Conecta la base de datos o agrega corredores</div><p>Ve a Configuración para conectar Google Sheets, o usa "+ Nuevo corredor" arriba para cargar corredores al instante.</p></div>`;
    return;
  }

  let filtered = state.runners;
  if (state.currentFilter === 'no_retirado_combined') {
    filtered = filtered.filter(r => isNoRetirado(r));
  } else if (state.currentFilter === 'entregado_o_devuelto') {
    filtered = filtered.filter(r => r.status === 'entregado' || r.status === 'devuelto');
  } else if (state.currentFilter !== 'all') {
    filtered = filtered.filter(r => r.status === state.currentFilter);
  }

  if (state.currentQuery.length >= 1) {
    filtered = filtered.filter(r => matchesRunnerSearch(r, state.currentQuery));
  }

  if (!state.runners.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">No hay corredores cargados</div><p>Importa el Excel desde Configuración.</p></div>`;
    return;
  }
  if (state.currentQuery.length >= 1 && !filtered.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">Sin resultados</div><p>Ningún corredor coincide con "${escapeHtml(state.currentQuery)}".</p></div>`;
    return;
  }

  let toRender = filtered;
  let truncated = false;
  if (state.currentQuery.length === 0 && state.currentFilter === 'all' && filtered.length > MAX_RENDER_UNFILTERED) {
    toRender = filtered.slice(0, MAX_RENDER_UNFILTERED);
    truncated = true;
  }

  list.innerHTML =
    toRender
      .map(r => {
        const metaText =
          [r.item, r.gender, r.team, r.age ? `${r.age} años` : ''].filter(Boolean).join(' · ') ||
          'Sin datos adicionales';
        return `
          <div class="runner-row">
            <div class="bib-badge mono" style="--badge-color:${badgeColorVar(r)}">${escapeHtml(r.bib)}</div>
            <div class="runner-info">
              <div class="name">${escapeHtml(fullName(r) || '(sin nombre)')}</div>
              <div class="meta">${escapeHtml(metaText)}</div>
              ${r.epc ? `<div class="epc-tag mono"><span class="epc-lbl">EPC</span><span class="epc-val">${escapeHtml(r.epc)}</span></div>` : ''}
            </div>
            <div class="status-badge ${statusClass(r)}">${statusLabel(r)}</div>
            <div class="runner-actions">${actionsForRunner(r)}</div>
          </div>
        `;
      })
      .join('') +
    (truncated
      ? `<div class="search-hint" style="text-align:center; padding:10px;">Mostrando ${MAX_RENDER_UNFILTERED} de ${filtered.length} · usa el buscador o los filtros para acotar</div>`
      : '');
}

export async function setStatus(bib, status, { onAfterLocalChange } = {}) {
  const r = state.runners.find(x => x.bib === String(bib));
  if (!r) return;

  if (status === 'devuelto' && r.status !== 'entregado') {
    showToast('Alerta: no se puede devolver un chip que no figura como entregado', true);
    return;
  }

  const nowTs = officialTimestamp(state.serverClockOffsetMs);
  const targetDeliveredAt =
    status === 'entregado' ? nowTs : status === 'pendiente' ? null : r.delivered_at;
  const targetReturnedAt =
    status === 'devuelto' ? nowTs : status === 'pendiente' || status === 'entregado' ? null : r.returned_at;

  r.status = status;
  r.delivered_at = targetDeliveredAt;
  r.returned_at = targetReturnedAt;

  state.pendingLocalEdits[r.bib] = {
    ...state.pendingLocalEdits[r.bib],
    status: r.status,
    delivered_at: r.delivered_at || null,
    returned_at: r.returned_at || null,
    expectedVersion: r.version || 0,
    updatedAt: Date.now()
  };

  persistRunnersAndConfig();
  if (onAfterLocalChange) onAfterLocalChange();

  const labels = {
    entregado: 'Chip entregado',
    devuelto: 'Chip devuelto',
    pendiente: 'Marcado como pendiente'
  };
  showToast(`${fullName(r) || 'Dorsal ' + r.bib}: ${labels[status]}`);

  if (!state.gasUrl) return;

  try {
    await submitOperation(
      'updateStatus',
      () => ({
        bib: r.bib,
        status,
        delivered_at: targetDeliveredAt || '',
        returned_at: targetReturnedAt || '',
        expectedVersion: (r.version || 0) + countQueuedVersionBumps(r.bib)
      }),
      {
        description: labels[status],
        onSuccess: statusResult => {
          if (statusResult && statusResult.version) {
            r.version = statusResult.version;
            if (state.pendingLocalEdits[r.bib] && state.pendingLocalEdits[r.bib].expectedVersion < r.version) {
              delete state.pendingLocalEdits[r.bib];
            }
            persistRunnersAndConfig();
          }
        }
      }
    );
  } catch (err) {
    console.error('Error al actualizar estado:', err);
  }
}
