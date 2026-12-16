import { COLUMN_ALIASES } from './config.js';
import { state, normalizeRunner, persistRunnersAndConfig, persistLastSync } from './state.js';
import { norm, fmtDate } from './utils.js';
import { submitOperation } from './api.js';
import { showToast, setSyncStatus } from './ui/toast.js';

export function buildHeaderMap(headers) {
  const lowerHeaders = headers.map(h => norm(h).toLowerCase());
  const map = {};
  for (const field in COLUMN_ALIASES) {
    const aliases = COLUMN_ALIASES[field];
    for (const alias of aliases) {
      const idx = lowerHeaders.indexOf(alias);
      if (idx !== -1) {
        map[field] = headers[idx];
        break;
      }
    }
  }
  return map;
}

export function mapRow(rawRow, headerMap) {
  const out = {};
  for (const field in COLUMN_ALIASES) {
    const key = headerMap[field];
    out[field] = key !== undefined ? norm(rawRow[key]) : '';
  }
  return out;
}

export function validateImportRows(rows) {
  if (!rows.length) return { error: 'El archivo no tiene filas de datos' };
  const headers = Object.keys(rows[0]);
  const headerMap = buildHeaderMap(headers);
  if (!headerMap.bib) return { error: 'No se encontró una columna de dorsal (bib)' };

  const mappedRows = rows.map(row => mapRow(row, headerMap)).filter(r => r.bib !== '');
  const seenBibs = new Set();
  const duplicateBibs = [];
  const seenEpcs = new Set();
  const duplicateEpcs = [];

  for (const r of mappedRows) {
    if (seenBibs.has(r.bib)) duplicateBibs.push(r.bib);
    else seenBibs.add(r.bib);

    if (r.epc) {
      if (seenEpcs.has(r.epc)) duplicateEpcs.push(r.epc);
      else seenEpcs.add(r.epc);
    }
  }

  if (duplicateBibs.length || duplicateEpcs.length) {
    return {
      error: `Importación detenida: ${duplicateBibs.length} dorsal(es) y ${duplicateEpcs.length} EPC duplicado(s)`
    };
  }

  return { headerMap, mappedRows };
}

export function handleFile(file, { onAfterImport } = {}) {
  if (!state.gasUrl) {
    showToast('Primero conecta la base de datos de Google Sheets arriba', true);
    return;
  }
  if (!window.XLSX) {
    showToast('No se pudo cargar la librería de Excel. Verifica tu conexión a internet.', true);
    return;
  }

  const reader = new FileReader();
  reader.onload = async function (e) {
    try {
      const data = new Uint8Array(e.target.result);
      const wb = window.XLSX.read(data, { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = window.XLSX.utils.sheet_to_json(sheet, { defval: '' });

      const validation = validateImportRows(rows);
      if (validation.error) {
        showToast(validation.error, true);
        return;
      }

      const { mappedRows } = validation;
      const existingByBib = {};
      state.runners.forEach(r => { existingByBib[r.bib] = r; });

      let newCount = 0;
      let keptCount = 0;
      let updatedCount = 0;

      const importedRunners = mappedRows.map(mapped => {
        const prev = existingByBib[mapped.bib];
        if (prev) {
          keptCount++;
          const participantChanged = Object.keys(mapped).some(
            key => norm(mapped[key]) !== norm(prev[key])
          );
          if (participantChanged) updatedCount++;
          return {
            ...prev,
            ...mapped,
            status: prev.status || 'pendiente',
            delivered_at: prev.delivered_at || '',
            returned_at: prev.returned_at || '',
            arrival_time: prev.arrival_time || '',
            arrival_timestamp: prev.arrival_timestamp || '',
            net_time: prev.net_time || '',
            penalty_sec: Number(prev.penalty_sec || 0),
            laps: Array.isArray(prev.laps) ? prev.laps : [],
            checkpoint_time: prev.checkpoint_time || '',
            checkpoint_timestamp: prev.checkpoint_timestamp || '',
            checkpoint_laps: Array.isArray(prev.checkpoint_laps) ? prev.checkpoint_laps : [],
            version: Number(prev.version || 0) + (participantChanged ? 1 : 0)
          };
        }
        newCount++;
        return {
          ...mapped,
          status: 'pendiente',
          delivered_at: '',
          returned_at: '',
          arrival_time: '',
          arrival_timestamp: '',
          version: 1
        };
      });

      const importedBibs = new Set(importedRunners.map(r => r.bib));
      const preservedRunners = state.runners.filter(r => !importedBibs.has(r.bib));
      const newRunners = [...importedRunners, ...preservedRunners];

      setSyncStatus('syncing', 'Subiendo a Google Sheets…');
      const importResult = await submitOperation(
        'mergeRunners',
        { runners: importedRunners },
        {
          description: 'Importación de participantes',
          // Evita saturar localStorage (5MB) con listas masivas de corredores
          skipOfflineQueue: importedRunners.length > 250
        }
      );

      state.runners = newRunners.map(normalizeRunner);
      if (importResult && importResult.eventStats) {
        state.raceConfig = { ...state.raceConfig, eventStats: importResult.eventStats };
      }
      persistRunnersAndConfig();

      const nowIso = new Date().toISOString();
      persistLastSync(nowIso);
      setSyncStatus('ok', 'Conectado · ' + fmtDate(nowIso));

      document.getElementById('import-summary').style.display = 'flex';
      document.getElementById('imp-count').textContent = state.runners.length;
      document.getElementById('imp-new').textContent = newCount;
      document.getElementById('imp-kept').textContent = keptCount;
      document.getElementById('imp-date').textContent = fmtDate(nowIso);

      showToast(
        importResult.queued
          ? `Importación en cola: ${newCount} nuevos, ${updatedCount} actualizados y ${preservedRunners.length} conservados`
          : `Base combinada: ${newCount} nuevos, ${updatedCount} actualizados y ${preservedRunners.length} anteriores conservados`
      );

      if (onAfterImport) onAfterImport();
    } catch (err) {
      console.error(err);
      setSyncStatus('error', 'Sin conexión con Google Sheets');
      showToast('No se pudo importar: ' + err.message, true);
    } finally {
      const fileInput = document.getElementById('file-input');
      if (fileInput) fileInput.value = '';
    }
  };
  reader.readAsArrayBuffer(file);
}
