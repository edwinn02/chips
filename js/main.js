import {
  state,
  persistRunnersAndConfig,
  persistOfflineQueue,
  persistGasUrl,
  persistTimingEnabled,
  persistCheckpointEnabled,
  persistSoundEnabled,
  persistLogo,
  persistDataRev
} from './state.js';
import { nowTimeStr } from './timing.js';
import {
  registerSyncCallbacks,
  gasPost,
  syncFromSheet,
  processOfflineQueue,
  startPolling
} from './api.js';
import { handleFile } from './importer.js';
import { exportArrivalsToExcel, exportResultsToExcel, exportPodiumPdf, exportEventPdf, exportCheckpointToExcel } from './exports.js';
import {
  showToast,
  setSyncStatus,
  updateOfflineBadge,
  updateConnBadge,
  updateClockStatus,
  applyLogo,
  removeLogo
} from './ui/toast.js';
import { renderDashboard, renderConfigStats } from './ui/dashboard.js';
import { renderRunnerList, setStatus } from './ui/entrega.js';
import {
  renderLiveHeatsPanel,
  tickLiveStopwatches,
  startHeatNow,
  startAllHeatsNow,
  clearHeatStart,
  setLapsModeEnabled,
  syncLapsCheckboxesUI,
  renderArrivalList,
  renderQuickLog,
  registerArrivalNow,
  addLapNow,
  addLapManual,
  removeLapAt,
  toggleArrivalEdit,
  saveArrivalManual,
  clearArrival,
  captureBlankTimestamp,
  quickRegisterArrival
} from './ui/llegadas.js';
import { populateResultsCategorySelect, renderResults } from './ui/resultados.js';
import { populateHeatConfigUI, saveHeatConfig } from './ui/configView.js';
import {
  openRunnerModal,
  closeRunnerModal,
  saveRunnerFromModal,
  openQuickEntryModal,
  closeQuickEntryModal,
  updateQuickEntryPreview,
  saveQuickEntryFromModal,
  deleteQuickEntryFromModal
} from './ui/modals.js';
import {
  renderStopwatchView,
  toggleStopwatch,
  markStopwatchLap,
  resetStopwatchClock,
  clearStopwatchSession,
  setStopwatchAutoReset,
  setStopwatchViewMode,
  setStopwatchRoundFilter,
  nextStopwatchRound,
  prevStopwatchRound,
  updateStopwatchLapBib,
  updateStopwatchLapPenalty,
  addStopwatchLapPenalty,
  deleteStopwatchLap,
  undoDeleteStopwatchLap,
  syncStopwatchToSheets,
  handleStopwatchVisibility,
  exportStopwatchExcel,
  exportStopwatchPdf
} from './ui/cronometro.js';
import {
  renderRaceSelector,
  selectRace,
  openNewRaceModal,
  closeNewRaceModal,
  createNewRaceFromModal,
  deleteRaceById
} from './ui/races.js';
import {
  initVoiceDictation,
  initCheckpointVoiceDictation,
  stopVoiceDictation,
  isVoiceDictationActive
} from './ui/voiceDictation.js';
import {
  renderCheckpointList,
  renderCheckpointQuickLog,
  saveCheckpointName,
  registerCheckpointNow,
  addCheckpointPassNow,
  addCheckpointPassManual,
  removeCheckpointPassAt,
  toggleCheckpointEdit,
  saveCheckpointManual,
  clearCheckpoint,
  captureBlankCheckpointTimestamp,
  quickRegisterCheckpoint
} from './ui/checkpoint.js';

function renderActiveView() {
  renderRaceSelector();
  switch (state.activeView) {
    case 'dashboard':
      renderDashboard();
      break;
    case 'entrega':
      renderRunnerList();
      break;
    case 'cronometro':
      renderStopwatchView();
      break;
    case 'checkpoint':
      renderCheckpointQuickLog();
      renderCheckpointList();
      break;
    case 'llegadas':
      renderLiveHeatsPanel();
      renderQuickLog();
      renderArrivalList();
      break;
    case 'resultados':
      populateResultsCategorySelect();
      renderResults();
      break;
    case 'config':
      renderConfigStats();
      break;
  }
}

function renderAllViews() {
  renderRaceSelector();
  renderDashboard();
  renderConfigStats();
  renderRunnerList();
  renderLiveHeatsPanel();
  renderArrivalList();
  renderQuickLog();
  renderCheckpointQuickLog();
  renderCheckpointList();
  populateResultsCategorySelect();
  renderResults();
}

const VIEW_META = {
  dashboard: {
    title: 'Resumen del evento',
    sub: 'Seguimiento de inscritos, entrega y devolución de chips'
  },
  entrega: {
    title: 'Entrega de chips',
    sub: 'Búsqueda rápida, entrega en mesa y registro de devoluciones'
  },
  cronometro: {
    title: 'Cronómetro por rondas',
    sub: 'Captura de precisión por pasadas, penalidades y clasificación'
  },
  checkpoint: {
    title: 'Punto de Control',
    sub: 'Verificación de paso en ruta, captura rápida y dictado por voz'
  },
  llegadas: {
    title: 'Control de llegadas',
    sub: 'Salidas por heat, captura rápida y registro de vueltas'
  },
  resultados: {
    title: 'Resultados oficiales',
    sub: 'Posiciones por tiempo neto, parciales por vuelta y exportación'
  },
  config: {
    title: 'Configuración',
    sub: 'Carreras guardadas, conexión con Google Sheets e importación'
  }
};

function openMobileSidebar() {
  document.body.classList.add('sidebar-open');
  const btn = document.getElementById('btn-mobile-menu');
  if (btn) btn.setAttribute('aria-expanded', 'true');
}

function closeMobileSidebar() {
  document.body.classList.remove('sidebar-open');
  const btn = document.getElementById('btn-mobile-menu');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleMobileSidebar() {
  if (document.body.classList.contains('sidebar-open')) closeMobileSidebar();
  else openMobileSidebar();
}

function switchView(view) {
  closeMobileSidebar();
  if (isVoiceDictationActive()) {
    stopVoiceDictation(true);
    showToast('Dictado por voz pausado al cambiar de vista');
  }
  state.activeView = view;
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  const target = document.getElementById('view-' + view);
  if (target) target.classList.add('active');
  document.querySelectorAll('nav.tabs button').forEach(b => {
    b.classList.toggle('active', b.dataset.view === view);
  });
  const meta = VIEW_META[view] || VIEW_META.dashboard;
  const titleEl = document.getElementById('view-title');
  const subEl = document.getElementById('view-subtitle');
  const crumbEl = document.getElementById('topbar-crumb');
  if (titleEl) titleEl.textContent = meta.title;
  if (subEl) subEl.textContent = meta.sub;
  if (crumbEl) crumbEl.textContent = meta.title;
  renderActiveView();
}

function updateTimingModuleUI() {
  const showVal = state.isTimingEnabled ? '' : 'none';
  document.getElementById('nav-llegadas').style.display = showVal;
  document.getElementById('nav-resultados').style.display = showVal;
  document.querySelectorAll('.mobile-nav-timing').forEach(btn => {
    btn.style.display = showVal;
  });
  document.getElementById('toggle-timing').checked = state.isTimingEnabled;

  if (!state.isTimingEnabled && (state.activeView === 'llegadas' || state.activeView === 'resultados')) {
    switchView('dashboard');
  }
}

function updateCheckpointModuleUI() {
  const showVal = state.isCheckpointEnabled ? '' : 'none';
  const navBtn = document.getElementById('nav-checkpoint');
  if (navBtn) navBtn.style.display = showVal;
  document.querySelectorAll('.mobile-nav-checkpoint').forEach(btn => {
    btn.style.display = showVal;
  });
  const chk = document.getElementById('toggle-checkpoint');
  if (chk) chk.checked = state.isCheckpointEnabled;

  if (!state.isCheckpointEnabled && state.activeView === 'checkpoint') {
    switchView('dashboard');
  }
}

function updateSoundButtonUI() {
  const btn = document.getElementById('btn-toggle-sound');
  if (!btn) return;
  btn.textContent = state.soundEnabled ? 'Sonido: Activado' : 'Sonido: Silencio';
}

function toggleTvMode() {
  document.body.classList.toggle('tv-mode');
}

function startLiveClock() {
  const el = document.getElementById('live-clock');
  const cpEl = document.getElementById('cp-live-clock');
  if (!el && !cpEl) return;
  const tickClock = () => {
    const t = nowTimeStr(state.serverClockOffsetMs, false);
    if (el) el.textContent = t;
    if (cpEl) cpEl.textContent = t;
    updateClockStatus();
  };
  tickClock();
  setInterval(tickClock, 1000);

  // Cronómetros en vivo por heat (actualización fluida a 10 Hz solo en pestaña Llegadas)
  setInterval(() => {
    if (state.activeView === 'llegadas') tickLiveStopwatches();
  }, 100);
}

function initEventDelegation() {
  // Acciones en lista de Entrega
  document.getElementById('runner-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'set-status') {
      setStatus(btn.dataset.bib, btn.dataset.status, {
        onAfterLocalChange: () => {
          renderRunnerList();
          renderDashboard();
        }
      });
    } else if (btn.dataset.action === 'edit-runner') {
      openRunnerModal(btn.dataset.bib);
    }
  });

  // Acciones en Control de salidas en vivo
  document.getElementById('live-heats-wrap').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const heat = btn.dataset.heat;
    const afterStart = {
      onAfterUpdate: () => {
        populateHeatConfigUI();
        renderArrivalList();
        renderResults();
      }
    };
    if (btn.dataset.action === 'start-heat-now') {
      startHeatNow(heat, afterStart);
    } else if (btn.dataset.action === 'restart-heat') {
      clearHeatStart(heat, afterStart);
    }
  });

  // Acciones en lista de Llegadas
  document.getElementById('arrival-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const bib = btn.dataset.bib;
    const callbacks = {
      onAfterUpdate: () => {
        renderLiveHeatsPanel();
        renderArrivalList();
        if (state.activeView === 'resultados') renderResults();
      }
    };
    switch (btn.dataset.action) {
      case 'register-arrival-now':
        registerArrivalNow(bib, callbacks);
        break;
      case 'add-lap-now':
        addLapNow(bib, callbacks);
        break;
      case 'add-lap-manual':
        addLapManual(bib, callbacks);
        break;
      case 'remove-lap':
        removeLapAt(bib, btn.dataset.lapIdx, callbacks);
        break;
      case 'toggle-arrival-edit':
        toggleArrivalEdit(bib);
        break;
      case 'save-arrival-manual':
        saveArrivalManual(bib, callbacks);
        break;
      case 'clear-arrival':
        clearArrival(bib, callbacks);
        break;
    }
  });

  // Acciones en historial rápido (abre modal limpio)
  document.getElementById('quick-log-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action="open-quick-modal"]');
    if (!btn) return;
    openQuickEntryModal(btn.dataset.entryId, 'arrival');
  });

  // Acciones en historial rápido del Punto de Control
  document.getElementById('cp-quick-log-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action="open-cp-quick-modal"]');
    if (!btn) return;
    openQuickEntryModal(btn.dataset.entryId, 'checkpoint');
  });

  // Acciones en lista de Punto de Control
  document.getElementById('cp-runner-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const bib = btn.dataset.bib;
    const callbacks = {
      onAfterUpdate: () => {
        renderCheckpointList();
        renderCheckpointQuickLog();
        if (state.activeView === 'resultados') renderResults();
      }
    };
    switch (btn.dataset.action) {
      case 'cp-register-now':
        registerCheckpointNow(bib, callbacks);
        break;
      case 'cp-add-pass-now':
        addCheckpointPassNow(bib, callbacks);
        break;
      case 'cp-add-pass-manual':
        addCheckpointPassManual(bib, callbacks);
        break;
      case 'cp-remove-pass':
        removeCheckpointPassAt(bib, btn.dataset.passIdx, callbacks);
        break;
      case 'cp-toggle-edit':
        toggleCheckpointEdit(bib);
        break;
      case 'cp-save-manual':
        saveCheckpointManual(bib, callbacks);
        break;
      case 'cp-clear':
        clearCheckpoint(bib, callbacks);
        break;
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  registerSyncCallbacks({
    onUpdate: () => renderActiveView(),
    onExplicit: () => populateHeatConfigUI()
  });

  startLiveClock();
  document.getElementById('gas-url-input').value = state.gasUrl;
  updateConnBadge();
  applyLogo();
  updateTimingModuleUI();
  updateCheckpointModuleUI();
  updateSoundButtonUI();
  updateOfflineBadge();
  initEventDelegation();

  // Logo upload
  document.getElementById('logo-input').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 1.5 * 1024 * 1024) {
      showToast('La imagen del logo es muy pesada (máx. 1.5 MB). Usa una versión más liviana.', true);
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = event => {
      const ok = persistLogo(event.target.result);
      if (!ok) {
        showToast('No se pudo guardar el logo en el almacenamiento local.', true);
        return;
      }
      applyLogo();
      showToast('Logo actualizado');
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('btn-remove-logo').addEventListener('click', () => {
    removeLogo();
    showToast('Logo removido');
  });

  // Módulo de cronometraje, punto de control, vueltas y sonido
  document.getElementById('toggle-timing').addEventListener('change', e => {
    persistTimingEnabled(e.target.checked);
    updateTimingModuleUI();
  });
  document.getElementById('toggle-checkpoint').addEventListener('change', e => {
    persistCheckpointEnabled(e.target.checked);
    updateCheckpointModuleUI();
  });
  const onLapsToggle = e => {
    setLapsModeEnabled(e.target.checked, {
      onAfterUpdate: () => {
        renderArrivalList();
        renderQuickLog();
        renderResults();
      }
    });
  };
  document.getElementById('toggle-laps-llegadas')?.addEventListener('change', onLapsToggle);
  document.getElementById('toggle-laps-config')?.addEventListener('change', onLapsToggle);
  syncLapsCheckboxesUI();
  document.getElementById('btn-toggle-sound').addEventListener('click', () => {
    persistSoundEnabled(!state.soundEnabled);
    updateSoundButtonUI();
  });

  // Conectividad y PWA (con auto-actualización cuando llega una nueva versión)
  window.addEventListener('online', () => processOfflineQueue());
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    let swReloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swReloaded) return;
      swReloaded = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register('./service-worker.js')
      .then(reg => reg.update().catch(() => {}))
      .catch(err => console.warn('PWA:', err));
  }

  // Navegación y menú lateral móvil
  document.querySelectorAll('nav.tabs button').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('btn-mobile-menu').addEventListener('click', toggleMobileSidebar);
  document.getElementById('btn-close-sidebar').addEventListener('click', closeMobileSidebar);
  document.getElementById('sidebar-backdrop').addEventListener('click', closeMobileSidebar);
  document.getElementById('btn-go-config').addEventListener('click', () => switchView('config'));

  // Botón Nuevo Corredor + Modal Corredor
  document.getElementById('btn-new-runner').addEventListener('click', () => openRunnerModal(null));
  document.getElementById('btn-new-runner-llegadas').addEventListener('click', () => openRunnerModal(null));
  document.getElementById('btn-new-runner-checkpoint').addEventListener('click', () => openRunnerModal(null));
  document.getElementById('btn-runner-modal-close').addEventListener('click', closeRunnerModal);
  document.getElementById('btn-runner-modal-cancel').addEventListener('click', closeRunnerModal);
  document.getElementById('runner-modal').addEventListener('click', e => {
    if (e.target.id === 'runner-modal') closeRunnerModal();
  });
  document.getElementById('runner-form').addEventListener('submit', e => {
    e.preventDefault();
    saveRunnerFromModal({
      onAfterSave: () => {
        populateHeatConfigUI();
        renderAllViews();
      }
    });
  });

  // Modal de Marca Rápida (Asignar / Corregir / Eliminar)
  document.getElementById('btn-quick-modal-close').addEventListener('click', closeQuickEntryModal);
  document.getElementById('btn-quick-modal-cancel').addEventListener('click', closeQuickEntryModal);
  document.getElementById('quick-entry-modal').addEventListener('click', e => {
    if (e.target.id === 'quick-entry-modal') closeQuickEntryModal();
  });
  document.getElementById('qm-bib').addEventListener('input', updateQuickEntryPreview);
  document.getElementById('quick-entry-form').addEventListener('submit', e => {
    e.preventDefault();
    saveQuickEntryFromModal({ onAfterUpdate: () => renderAllViews() });
  });
  document.getElementById('btn-quick-modal-delete').addEventListener('click', () => {
    deleteQuickEntryFromModal({ onAfterUpdate: () => renderAllViews() });
  });

  // Cerrar modales con Escape y atajos de teclado del Cronómetro (Espacio / Enter / R)
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeMobileSidebar();
      closeRunnerModal();
      closeQuickEntryModal();
      closeNewRaceModal();
      return;
    }

    if (state.activeView !== 'cronometro') return;
    if (e.repeat) return;

    const modalOpen =
      document.getElementById('runner-modal')?.classList.contains('open') ||
      document.getElementById('quick-entry-modal')?.classList.contains('open') ||
      document.getElementById('new-race-modal')?.classList.contains('open');
    if (modalOpen) return;

    const tag = (e.target && e.target.tagName) || '';
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable;
    if (isTyping) {
      if (e.key === 'Enter' && (e.target.classList.contains('sw-bib-input') || e.target.classList.contains('sw-pen-input'))) {
        e.preventDefault();
        e.target.blur();
      }
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
        document.activeElement.blur();
      }
      markStopwatchLap();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
        document.activeElement.blur();
      }
      toggleStopwatch();
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      resetStopwatchClock();
    }
  });

  // Multi-carrera: selector en header, panel en Configuración y modal Nueva Carrera
  const onRaceSwitched = () => {
    populateHeatConfigUI();
    renderAllViews();
  };
  document.getElementById('header-race-select').addEventListener('change', e => {
    selectRace(e.target.value, { onSwitched: onRaceSwitched });
  });
  document.getElementById('btn-header-new-race').addEventListener('click', openNewRaceModal);
  document.getElementById('btn-config-new-race').addEventListener('click', openNewRaceModal);
  document.getElementById('btn-new-race-close').addEventListener('click', closeNewRaceModal);
  document.getElementById('btn-new-race-cancel').addEventListener('click', closeNewRaceModal);
  document.getElementById('new-race-modal').addEventListener('click', e => {
    if (e.target.id === 'new-race-modal') closeNewRaceModal();
  });
  document.getElementById('new-race-form').addEventListener('submit', e => {
    e.preventDefault();
    createNewRaceFromModal({ onSwitched: onRaceSwitched });
  });
  document.getElementById('races-list-wrap').addEventListener('click', e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'select-race') {
      selectRace(btn.dataset.raceId, { onSwitched: onRaceSwitched });
    } else if (btn.dataset.action === 'delete-race') {
      deleteRaceById(btn.dataset.raceId, { onSwitched: onRaceSwitched });
    }
  });

  const onEl = (id, evt, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener(evt, fn);
  };

  // Botones y delegación de la vista Cronómetro
  document.addEventListener('visibilitychange', handleStopwatchVisibility);
  onEl('btn-sw-toggle', 'click', e => {
    e.currentTarget.blur();
    toggleStopwatch();
  });
  onEl('btn-sw-mark', 'click', e => {
    e.currentTarget.blur();
    markStopwatchLap();
  });
  onEl('btn-sw-reset', 'click', e => {
    e.currentTarget.blur();
    resetStopwatchClock();
  });
  onEl('btn-sw-next-round', 'click', e => {
    e.currentTarget.blur();
    nextStopwatchRound();
  });
  onEl('btn-sw-prev-round', 'click', e => {
    e.currentTarget.blur();
    prevStopwatchRound();
  });
  onEl('chk-sw-auto-reset', 'change', e => {
    e.currentTarget.blur();
    setStopwatchAutoReset(e.target.checked);
  });
  onEl('sw-view-mode', 'change', e => {
    e.currentTarget.blur();
    setStopwatchViewMode(e.target.value);
  });
  onEl('sw-round-filter', 'change', e => {
    e.currentTarget.blur();
    setStopwatchRoundFilter(e.target.value);
  });
  onEl('btn-sw-sync', 'click', e => {
    e.currentTarget.blur();
    syncStopwatchToSheets({
      onAfterSync: () => {
        populateResultsCategorySelect();
        renderResults();
        renderArrivalList();
      }
    });
  });
  onEl('btn-sw-undo', 'click', e => {
    e.currentTarget.blur();
    undoDeleteStopwatchLap();
  });
  onEl('btn-sw-export-excel', 'click', exportStopwatchExcel);
  onEl('btn-sw-export-pdf', 'click', exportStopwatchPdf);
  onEl('btn-sw-clear', 'click', clearStopwatchSession);

  const swList = document.getElementById('sw-laps-list');
  if (swList) {
    swList.addEventListener('input', e => {
      const bibInput = e.target.closest('input[data-sw-bib-id]');
      if (bibInput) {
        updateStopwatchLapBib(bibInput.dataset.swBibId, bibInput.value);
        return;
      }
      const penInput = e.target.closest('input[data-sw-pen-id]');
      if (penInput) {
        updateStopwatchLapPenalty(penInput.dataset.swPenId, penInput.value);
      }
    });
    swList.addEventListener('click', e => {
      const addPenBtn = e.target.closest('button[data-action="sw-add-penalty"]');
      if (addPenBtn) {
        addPenBtn.blur();
        addStopwatchLapPenalty(addPenBtn.dataset.lapId, Number(addPenBtn.dataset.delta || 5));
        return;
      }
      const btn = e.target.closest('button[data-action="sw-delete-lap"]');
      if (!btn) return;
      deleteStopwatchLap(btn.dataset.lapId);
    });
  }

  // Salida simultánea de todos los heats
  document.getElementById('btn-start-all-heats').addEventListener('click', () => {
    startAllHeatsNow({
      onAfterUpdate: () => {
        populateHeatConfigUI();
        renderArrivalList();
        renderResults();
      }
    });
  });

  // Exportaciones, TV e Impresión
  document.getElementById('btn-export-event-pdf').addEventListener('click', exportEventPdf);
  document.getElementById('btn-export-arrivals-excel').addEventListener('click', exportArrivalsToExcel);
  document.getElementById('btn-export-cp-excel').addEventListener('click', exportCheckpointToExcel);
  document.getElementById('btn-export-results-excel').addEventListener('click', exportResultsToExcel);
  document.getElementById('btn-export-podium-pdf').addEventListener('click', exportPodiumPdf);
  document.getElementById('btn-toggle-tv').addEventListener('click', toggleTvMode);
  document.getElementById('btn-tv-exit').addEventListener('click', toggleTvMode);
  document.getElementById('btn-print-results').addEventListener('click', () => window.print());

  // Importación de Excel
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');
  const onAfterImport = () => {
    populateHeatConfigUI();
    renderAllViews();
  };
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', e => {
    e.preventDefault();
    dropzone.classList.add('drag');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0], { onAfterImport });
  });
  fileInput.addEventListener('change', e => {
    if (e.target.files.length) handleFile(e.target.files[0], { onAfterImport });
  });

  // Búsquedas
  document.getElementById('search-input').addEventListener('input', e => {
    state.currentQuery = e.target.value.trim();
    renderRunnerList();
  });
  document.getElementById('arrival-search-input').addEventListener('input', e => {
    state.arrivalQuery = e.target.value.trim();
    renderArrivalList();
  });
  document.getElementById('cp-search-input').addEventListener('input', e => {
    state.checkpointQuery = e.target.value.trim();
    renderCheckpointList();
  });

  // Botones de sincronización manual
  document.getElementById('btn-refresh-entrega').addEventListener('click', () => syncFromSheet(true, true));
  document.getElementById('btn-refresh-llegadas').addEventListener('click', () => syncFromSheet(true, true));
  document.getElementById('btn-refresh-checkpoint').addEventListener('click', () => syncFromSheet(true, true));
  document.getElementById('btn-refresh-resultados').addEventListener('click', () => syncFromSheet(true, true));

  // Punto de Control: nombre, entrada rápida, captura sin dorsal, voz y filtros
  const cpCallbacks = {
    onAfterUpdate: () => {
      renderCheckpointList();
      renderCheckpointQuickLog();
      if (state.activeView === 'resultados') renderResults();
    }
  };
  document.getElementById('btn-cp-save-name').addEventListener('click', () => saveCheckpointName(cpCallbacks));
  document.getElementById('btn-cp-quick-register').addEventListener('click', () => quickRegisterCheckpoint(cpCallbacks));
  document.getElementById('btn-cp-quick-capture').addEventListener('click', () => captureBlankCheckpointTimestamp(cpCallbacks));
  initCheckpointVoiceDictation(cpCallbacks);
  document.getElementById('cp-quick-bib-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      quickRegisterCheckpoint(cpCallbacks);
    }
  });
  const setCheckpointFilter = filterVal => {
    state.checkpointFilter = filterVal;
    document.querySelectorAll('#view-checkpoint .chip-filter').forEach(b => {
      b.classList.toggle('active', b.dataset.cpfilter === filterVal);
    });
    renderCheckpointList();
  };
  document.querySelectorAll('#view-checkpoint .chip-filter').forEach(btn => {
    btn.addEventListener('click', () => setCheckpointFilter(btn.dataset.cpfilter));
  });
  document.querySelectorAll('#view-checkpoint .cp-kpi-filter').forEach(card => {
    card.addEventListener('click', () => setCheckpointFilter(card.dataset.cpfilter));
  });

  // Entrada rápida de dorsales + Captura de tiempo sin dorsal
  const quickCallbacks = {
    onAfterUpdate: () => {
      renderLiveHeatsPanel();
      renderArrivalList();
      if (state.activeView === 'resultados') renderResults();
      if (state.activeView === 'dashboard') renderDashboard();
    }
  };
  document.getElementById('btn-quick-register').addEventListener('click', () => quickRegisterArrival(quickCallbacks));
  document.getElementById('btn-quick-capture-time').addEventListener('click', () => captureBlankTimestamp(quickCallbacks));
  initVoiceDictation(quickCallbacks);
  document.getElementById('quick-bib-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      quickRegisterArrival(quickCallbacks);
    }
  });

  // Filtros de Llegadas (aislados a #view-llegadas)
  document.querySelectorAll('#view-llegadas .chip-filter').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#view-llegadas .chip-filter').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.arrivalFilter = btn.dataset.afilter;
      renderArrivalList();
    });
  });

  // Filtros de Resultados
  document.getElementById('results-heat-select').addEventListener('change', renderResults);
  document.getElementById('results-category-select').addEventListener('change', renderResults);
  document.getElementById('results-gender-select').addEventListener('change', renderResults);
  document.getElementById('results-team-select').addEventListener('change', renderResults);
  document.getElementById('exclude-overall-chk').addEventListener('change', renderResults);

  // Guardar horarios de heats
  document.getElementById('btn-save-heats').addEventListener('click', () => {
    saveHeatConfig({ onAfterSave: () => renderAllViews() });
  });

  // Tarjetas clicables del Dashboard -> saltan a Entrega sin alterar filtros de Llegadas
  document.querySelectorAll('.stat-clickable').forEach(card => {
    card.addEventListener('click', () => {
      const filterValue = card.dataset.gotoFilter;
      state.currentQuery = '';
      document.getElementById('search-input').value = '';
      state.currentFilter = filterValue;
      document.querySelectorAll('#view-entrega .chip-filter').forEach(b => {
        b.classList.toggle('active', b.dataset.filter === filterValue);
      });
      switchView('entrega');
    });
  });

  // Filtros de Entrega (aislados a #view-entrega)
  document.querySelectorAll('#view-entrega .chip-filter').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#view-entrega .chip-filter').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.currentFilter = btn.dataset.filter;
      renderRunnerList();
    });
  });

  // Guardar URL de Apps Script
  document.getElementById('btn-save-url').addEventListener('click', async () => {
    const val = document.getElementById('gas-url-input').value.trim();
    if (!val) {
      showToast('Pega la URL de tu Google Apps Script', true);
      return;
    }
    if (!val.includes('script.google.com')) {
      showToast('Esa URL no parece ser de Google Apps Script', true);
      return;
    }
    persistGasUrl(val);
    persistDataRev('');
    updateConnBadge();
    await syncFromSheet(true, true);
    startPolling();
    renderAllViews();
  });

  // Fijar línea base de estadísticas del evento
  document.getElementById('btn-reset-event-stats').addEventListener('click', async () => {
    if (!state.gasUrl) {
      showToast('Primero conecta la base de datos', true);
      return;
    }
    const msg = `¿Fijar la cantidad actual de corredores (${state.runners.length}) como línea base? Los contadores de "registros nuevos" y "modificaciones" volverán a cero desde ahora. Ningún corredor se borra.`;
    if (!confirm(msg)) return;
    try {
      await gasPost({ action: 'resetEventStats' });
      await syncFromSheet(true, true);
      showToast('Línea base actualizada');
    } catch (err) {
      showToast('No se pudo actualizar: ' + err.message, true);
    }
  });

  // Borrar toda la base de datos
  document.getElementById('btn-reset').addEventListener('click', async () => {
    if (!state.gasUrl) {
      showToast('Primero conecta la base de datos', true);
      return;
    }
    const msg =
      '¿Seguro que quieres borrar toda la base de datos de corredores en Google Sheets? Esta acción no se puede deshacer y afecta a todos los dispositivos conectados.';
    if (!confirm(msg)) return;
    try {
      await gasPost({ action: 'reset' });
      state.runners = [];
      state.arrivalLog = [];
      state.checkpointLog = [];
      state.offlineQueue = [];
      state.pendingLocalEdits = {};
      state.arrivalEditOpen = {};
      state.checkpointEditOpen = {};
      state.raceConfig = { ...state.raceConfig, eventStats: null };
      persistRunnersAndConfig();
      persistOfflineQueue();
      persistDataRev('');
      updateOfflineBadge();
      document.getElementById('import-summary').style.display = 'none';
      populateHeatConfigUI();
      renderAllViews();
      showToast('Base de datos borrada en Google Sheets');
    } catch (err) {
      showToast('No se pudo borrar: ' + err.message, true);
    }
  });

  // Carga inicial
  populateHeatConfigUI();
  renderAllViews();
  if (state.gasUrl) {
    syncFromSheet(true, true);
    startPolling();
  } else {
    setSyncStatus(null, 'Sin configurar');
  }
});
