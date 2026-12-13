import { state, normalizeRunner, persistRunnersAndConfig } from '../state.js';
import { escapeHtml, fullName, norm } from '../utils.js';
import { submitOperation, syncFromSheet } from '../api.js';
import { showToast } from './toast.js';
import { getUniqueHeats } from './configView.js';
import { playFeedback } from './sound.js';

let editingOriginalBib = null;
let activeQuickEntryId = null;

function refreshHeatDatalist() {
  const dl = document.getElementById('heat-suggestions');
  if (!dl) return;
  const heats = getUniqueHeats();
  const options = heats.length ? heats : ['General', 'Heat 1', 'Heat 2'];
  dl.innerHTML = options.map(h => `<option value="${escapeHtml(h)}"></option>`).join('');
}

export function openRunnerModal(bibToEdit = null) {
  const backdrop = document.getElementById('runner-modal');
  if (!backdrop) return;

  refreshHeatDatalist();
  editingOriginalBib = bibToEdit ? String(bibToEdit) : null;
  const runner = editingOriginalBib
    ? state.runners.find(r => r.bib === editingOriginalBib)
    : null;

  document.getElementById('runner-modal-title').textContent = runner
    ? `Editar corredor #${runner.bib}`
    : 'Nuevo corredor';

  document.getElementById('rf-bib').value = runner ? runner.bib : '';
  document.getElementById('rf-name').value = runner ? runner.name || '' : '';
  document.getElementById('rf-surname').value = runner ? runner.surname || '' : '';
  const defaultHeat = getUniqueHeats()[0] || 'General';
  document.getElementById('rf-item').value = runner ? runner.item || '' : defaultHeat;
  document.getElementById('rf-gender').value = runner ? runner.gender || '' : '';
  document.getElementById('rf-age-group').value = runner ? runner.age_group || '' : '';
  document.getElementById('rf-team').value = runner ? runner.team || '' : '';
  document.getElementById('rf-id-card').value = runner ? runner.id_card || '' : '';
  document.getElementById('rf-epc').value = runner ? runner.epc || '' : '';

  backdrop.classList.add('open');
  setTimeout(() => {
    const firstInput = runner ? document.getElementById('rf-name') : document.getElementById('rf-bib');
    if (firstInput) firstInput.focus();
  }, 30);
}

export function closeRunnerModal() {
  const backdrop = document.getElementById('runner-modal');
  if (backdrop) backdrop.classList.remove('open');
  editingOriginalBib = null;
}

export async function saveRunnerFromModal({ onAfterSave } = {}) {
  const bib = norm(document.getElementById('rf-bib').value);
  if (!bib) {
    showToast('El número de dorsal es obligatorio', true);
    document.getElementById('rf-bib').focus();
    return;
  }

  const isEdit = editingOriginalBib !== null;
  const conflict = state.runners.find(
    r => r.bib === bib && (!isEdit || r.bib !== editingOriginalBib)
  );
  if (conflict) {
    showToast(`Ya existe un corredor con el dorsal ${bib} (${fullName(conflict) || 'sin nombre'})`, true);
    return;
  }

  const runnerData = {
    bib,
    name: norm(document.getElementById('rf-name').value),
    surname: norm(document.getElementById('rf-surname').value),
    item: norm(document.getElementById('rf-item').value) || 'General',
    gender: norm(document.getElementById('rf-gender').value),
    age_group: norm(document.getElementById('rf-age-group').value),
    team: norm(document.getElementById('rf-team').value),
    id_card: norm(document.getElementById('rf-id-card').value),
    epc: norm(document.getElementById('rf-epc').value)
  };

  if (isEdit) {
    const idx = state.runners.findIndex(r => r.bib === editingOriginalBib);
    if (idx >= 0) {
      state.runners[idx] = normalizeRunner({
        ...state.runners[idx],
        ...runnerData,
        version: Number(state.runners[idx].version || 0) + 1
      });
    }
  } else {
    state.runners.push(
      normalizeRunner({
        ...runnerData,
        status: 'pendiente',
        version: 1
      })
    );
  }

  persistRunnersAndConfig();
  const prevBib = editingOriginalBib;
  closeRunnerModal();
  if (onAfterSave) onAfterSave();
  showToast(isEdit ? `Corredor #${bib} actualizado` : `Corredor #${bib} agregado`);

  if (!state.gasUrl) return;

  try {
    const res = await submitOperation(
      'upsertRunner',
      {
        mode: isEdit ? 'edit' : 'create',
        originalBib: prevBib || bib,
        runner: runnerData
      },
      { description: isEdit ? `Edición dorsal ${bib}` : `Alta dorsal ${bib}` }
    );
    if (res && res.eventStats) {
      state.raceConfig = { ...state.raceConfig, eventStats: res.eventStats };
      persistRunnersAndConfig();
      if (onAfterSave) onAfterSave();
    }
  } catch (err) {
    // Fallback automático si el Apps Script desplegado aún es v2/v3 sin upsertRunner
    if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
      const target = state.runners.find(r => r.bib === bib);
      if (target) {
        await submitOperation('mergeRunners', { runners: [target] }, { description: `Guardar dorsal ${bib}` });
      }
    }
  }
}

/* ---------- Modal de asignación / corrección / borrado de marca rápida ---------- */
export function openQuickEntryModal(entryId) {
  const entry = state.arrivalLog.find(x => String(x.id) === String(entryId));
  if (!entry) return;

  activeQuickEntryId = String(entry.id);
  const backdrop = document.getElementById('quick-entry-modal');
  const title = document.getElementById('quick-modal-title');
  const timeEl = document.getElementById('qm-time');
  const bibInput = document.getElementById('qm-bib');

  if (title) title.textContent = entry.bib ? `Corregir dorsal #${entry.bib}` : 'Asignar dorsal a marca capturada';
  if (timeEl) timeEl.textContent = entry.time || '—';
  if (bibInput) bibInput.value = entry.bib || '';

  updateQuickEntryPreview();
  backdrop.classList.add('open');
  setTimeout(() => {
    if (bibInput) {
      bibInput.focus();
      bibInput.select();
    }
  }, 30);
}

export function closeQuickEntryModal() {
  const backdrop = document.getElementById('quick-entry-modal');
  if (backdrop) backdrop.classList.remove('open');
  activeQuickEntryId = null;
}

export function updateQuickEntryPreview() {
  const box = document.getElementById('qm-preview');
  const bibInput = document.getElementById('qm-bib');
  if (!box || !bibInput) return;

  const bib = bibInput.value.trim();
  if (!bib) {
    box.className = 'runner-preview-box';
    box.innerHTML = 'Escribe el número de dorsal para ver al participante.';
    return;
  }

  const r = state.runners.find(x => x.bib === bib);
  if (!r) {
    box.className = 'runner-preview-box warn';
    box.innerHTML = `⚠ Dorsal <strong>${escapeHtml(bib)}</strong> no está en la base local.`;
    return;
  }

  const extra = [r.item ? `Heat ${r.item}` : '', r.age_group, r.gender].filter(Boolean).join(' · ');
  const existingNote = r.arrival_time
    ? `<div style="margin-top:4px; color:var(--amber);">Ya tiene llegada registrada a las <span class="mono">${escapeHtml(r.arrival_time)}</span></div>`
    : '';

  box.className = 'runner-preview-box found';
  box.innerHTML = `
    <div><strong>#${escapeHtml(r.bib)} · ${escapeHtml(fullName(r) || '(sin nombre)')}</strong></div>
    <div style="font-size:12px; color:var(--text-muted); margin-top:2px;">${escapeHtml(extra || 'Sin datos adicionales')}</div>
    ${existingNote}
  `;
}

export async function saveQuickEntryFromModal({ onAfterUpdate } = {}) {
  const entry = state.arrivalLog.find(x => String(x.id) === String(activeQuickEntryId));
  if (!entry) return;

  const newBib = norm(document.getElementById('qm-bib').value);
  if (!newBib) {
    showToast('Ingresa un número de dorsal válido', true);
    return;
  }

  const oldBib = norm(entry.bib);
  if (oldBib && newBib === oldBib) {
    closeQuickEntryModal();
    return;
  }

  // Aplicar cambio localmente para respuesta inmediata
  const lapsMode = !!state.raceConfig.lapsEnabled;
  if (oldBib) {
    const oldRunner = state.runners.find(r => r.bib === oldBib);
    if (oldRunner) {
      const remaining = (oldRunner.laps || []).filter(l => l.time !== entry.time);
      if (remaining.length !== (oldRunner.laps || []).length || oldRunner.arrival_time === entry.time) {
        oldRunner.laps = remaining;
        const last = remaining.length ? remaining[remaining.length - 1] : null;
        oldRunner.arrival_time = last ? last.time : '';
        oldRunner.arrival_timestamp = last ? last.timestamp : '';
      }
    }
  }

  const targetRunner = state.runners.find(r => r.bib === newBib);
  let localOfficial = false;
  let assignedLapNum = 0;
  if (targetRunner) {
    if (lapsMode) {
      const nextLaps = Array.isArray(targetRunner.laps) ? [...targetRunner.laps] : [];
      nextLaps.push({ time: entry.time, timestamp: entry.recorded_at || '' });
      nextLaps.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
      const latest = nextLaps[nextLaps.length - 1];
      targetRunner.laps = nextLaps;
      targetRunner.arrival_time = latest.time;
      targetRunner.arrival_timestamp = latest.timestamp;
      localOfficial = true;
      assignedLapNum = nextLaps.length;
    } else if (!targetRunner.arrival_time) {
      targetRunner.laps = [{ time: entry.time, timestamp: entry.recorded_at || '' }];
      targetRunner.arrival_time = entry.time;
      targetRunner.arrival_timestamp = entry.recorded_at || '';
      localOfficial = true;
      assignedLapNum = 1;
    }
  }

  entry.bib = newBib;
  entry.matched = !!targetRunner;
  entry.was_official = localOfficial;
  if (assignedLapNum) entry.lapNumber = assignedLapNum;
  entry.runnerName = targetRunner ? fullName(targetRunner) : '';
  persistRunnersAndConfig();
  playFeedback('ok');
  closeQuickEntryModal();
  if (onAfterUpdate) onAfterUpdate();

  if (!state.gasUrl) {
    showToast(`Marca ${entry.time} asignada al dorsal #${newBib}`);
    return;
  }

  const result = await submitOperation(
    'correctQuickArrival',
    {
      logId: entry.serverId || entry.id,
      oldBib,
      newBib,
      time: entry.time,
      recordedAt: entry.recorded_at || '',
      lapsMode
    },
    { description: oldBib ? `Corrección ${oldBib} → ${newBib}` : `Asignar dorsal ${newBib}` }
  );

  if (!result.queued) {
    entry.matched = result.matched;
    entry.was_official = result.wasOfficial;
    entry.runnerName = result.runnerName || entry.runnerName;
    await syncFromSheet(false, true);
  }
  showToast(`✓ Dorsal #${newBib} guardado (${entry.time})`);
}

export async function deleteQuickEntryFromModal({ onAfterUpdate } = {}) {
  const entry = state.arrivalLog.find(x => String(x.id) === String(activeQuickEntryId));
  if (!entry) return;

  const bib = norm(entry.bib);
  const confirmMsg = bib
    ? `¿Eliminar el registro de las ${entry.time} (dorsal #${bib})? Si era su llegada oficial, también se limpiará.`
    : `¿Eliminar la marca capturada de las ${entry.time}?`;
  if (!confirm(confirmMsg)) return;

  let clearedLocal = false;
  if (bib) {
    const runner = state.runners.find(r => r.bib === bib);
    if (runner) {
      const remaining = (runner.laps || []).filter(l => l.time !== entry.time);
      if (remaining.length !== (runner.laps || []).length || runner.arrival_time === entry.time) {
        runner.laps = remaining;
        const last = remaining.length ? remaining[remaining.length - 1] : null;
        runner.arrival_time = last ? last.time : '';
        runner.arrival_timestamp = last ? last.timestamp : '';
        clearedLocal = true;
      }
    }
  }

  state.arrivalLog = state.arrivalLog.filter(x => String(x.id) !== String(entry.id));
  persistRunnersAndConfig();
  closeQuickEntryModal();
  if (onAfterUpdate) onAfterUpdate();
  showToast('Registro eliminado del historial');

  if (!state.gasUrl) return;

  try {
    await submitOperation(
      'deleteQuickArrival',
      {
        logId: entry.serverId || entry.id,
        bib,
        time: entry.time,
        clearRunnerArrival: clearedLocal || !!entry.was_official
      },
      { description: `Eliminar marca ${entry.time}` }
    );
  } catch (err) {
    if (clearedLocal && bib && err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
      const r = state.runners.find(x => x.bib === bib);
      await submitOperation(
        'updateArrival',
        { bib, arrival_time: '', arrival_timestamp: '', expectedVersion: r ? r.version : 0 },
        { description: `Limpiar llegada ${bib}` }
      );
    }
  }
}
