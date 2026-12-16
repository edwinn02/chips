import { state } from './state.js';
import { fullName, fmtRaceDate, normalizeGender } from './utils.js';
import { getElapsedMs, getCheckpointElapsedMs, getRunnerLapSplits, msToClock, computeResults } from './timing.js';
import { showToast } from './ui/toast.js';

function safeSheetName(raw, usedNames) {
  let clean = String(raw || 'Hoja')
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 28);
  if (!clean) clean = 'Hoja';
  let candidate = clean;
  let seq = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = `_${seq++}`;
    candidate = clean.slice(0, 31 - suffix.length) + suffix;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function buildResultRow(entry, idx, heatStartTimes, maxLaps = 0, includeCheckpoint = false) {
  const heatStart = (heatStartTimes || {})[entry.r.item] || '';
  const row = {
    'Pos.': idx + 1,
    'Dorsal': entry.r.bib,
    'Nombre': fullName(entry.r) || '(sin nombre)',
    'Heat': entry.r.item || '',
    'Categoría': entry.r.age_group || '',
    'Género': entry.r.gender || '',
    'Equipo': entry.r.team || '',
    'Absoluto': entry.isOverall ? 'Sí' : '',
    'Hora Salida': heatStart,
    'Hora Llegada': entry.r.arrival_time || ''
  };
  if (includeCheckpoint) {
    const cpMs = getCheckpointElapsedMs(entry.r, heatStartTimes);
    row['Verificación PC'] = entry.r.checkpoint_time ? 'Verificado' : 'Sin PC';
    row['Hora Punto Control'] = entry.r.checkpoint_time || '';
    row['Parcial Punto Control'] = cpMs !== null && cpMs >= 0 ? msToClock(cpMs, true) : '';
  }
  if (maxLaps > 1 || state.raceConfig.lapsEnabled) {
    row['Vueltas'] = entry.lapsCount || 0;
    const splits = getRunnerLapSplits(entry.r, heatStartTimes);
    for (let i = 0; i < maxLaps; i++) {
      const sp = splits[i];
      row[`Vuelta ${i + 1}`] = sp
        ? (sp.splitMs !== null && sp.splitMs >= 0 ? msToClock(sp.splitMs, true) : sp.time)
        : '';
    }
  }
  row['Penalidad (s)'] = Math.max(0, Number(entry.r.penalty_sec || 0) || 0);
  row['Tiempo Neto'] = msToClock(entry.elapsedMs, true);
  return row;
}

export function exportArrivalsToExcel() {
  if (!window.XLSX) {
    showToast('No se pudo cargar la librería de Excel. Verifica tu conexión a internet.', true);
    return;
  }
  const registered = state.runners.filter(r => !!(r.arrival_time || r.net_time));
  registered.sort((a, b) =>
    (a.arrival_timestamp || a.arrival_time || '').localeCompare(b.arrival_timestamp || b.arrival_time || '')
  );

  if (!registered.length) {
    showToast('No hay llegadas registradas para exportar', true);
    return;
  }

  const maxLaps = registered.reduce((max, r) => Math.max(max, (r.laps && r.laps.length) || 0), 0);
  const includeLaps = state.raceConfig.lapsEnabled || maxLaps > 1;

  const rows = registered.map((r, index) => {
    const heatStart = (state.raceConfig.heatStartTimes || {})[r.item] || '';
    const elapsedMs = getElapsedMs(r, state.raceConfig.heatStartTimes);
    const elapsedClock = elapsedMs !== null ? msToClock(elapsedMs, true) : '—';
    const statusTxt = r.status === 'entregado' ? 'Entregado' : (r.status === 'devuelto' ? 'Devuelto' : 'No retirado');
    const splits = getRunnerLapSplits(r, state.raceConfig.heatStartTimes);

    const out = {
      '#': index + 1,
      'Dorsal': r.bib,
      'Nombre': r.name || '',
      'Apellido': r.surname || '',
      'Heat / Distancia': r.item || '',
      'Categoría': r.age_group || '',
      'Género': r.gender || '',
      'Equipo': r.team || '',
      'Hora Salida Heat': heatStart || 'No configurada',
      'Hora Última Llegada': r.arrival_time || ''
    };
    if (includeLaps) {
      out['Vueltas'] = splits.length;
      for (let i = 0; i < maxLaps; i++) {
        const sp = splits[i];
        out[`Vuelta ${i + 1}`] = sp
          ? (sp.splitMs !== null && sp.splitMs >= 0 ? msToClock(sp.splitMs, true) : sp.time)
          : '';
      }
    }
    out['Tiempo Neto (Total)'] = elapsedClock;
    out['Estado Chip'] = statusTxt;
    out['Timestamp Oficial'] = r.arrival_timestamp || '';
    return out;
  });

  const worksheet = window.XLSX.utils.json_to_sheet(rows);
  const workbook = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(workbook, worksheet, 'Llegadas_y_Tiempos');

  const raceTitle = (state.raceConfig.raceName || 'Carrera').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `Llegadas_y_Tiempos_${raceTitle}_${new Date().toISOString().slice(0, 10)}.xlsx`;
  window.XLSX.writeFile(workbook, fileName);
  showToast(`Excel exportado con ${rows.length} llegadas registradas`);
}

export function exportResultsToExcel() {
  if (!window.XLSX) {
    showToast('No se pudo cargar la librería de Excel. Verifica tu conexión a internet.', true);
    return;
  }

  const heatFilter = document.getElementById('results-heat-select')?.value || 'all';
  const catFilter = document.getElementById('results-category-select')?.value || 'all';
  const genderFilter = document.getElementById('results-gender-select')?.value || 'all';
  const teamFilter = document.getElementById('results-team-select')?.value || 'all';
  const excludeOverall = !!document.getElementById('exclude-overall-chk')?.checked;
  const heatTimes = state.raceConfig.heatStartTimes || {};

  const { filteredWithTime, allWithTime } = computeResults(state.runners, heatTimes, {
    heatFilter,
    catFilter,
    genderFilter,
    teamFilter,
    excludeOverall,
    lapsMode: !!state.raceConfig.lapsEnabled
  });

  if (!allWithTime.length) {
    showToast('No hay resultados calculados para exportar', true);
    return;
  }

  const maxLaps = allWithTime.reduce((m, e) => Math.max(m, e.lapsCount || 0), 0);
  const hasCp = state.runners.some(r => !!r.checkpoint_time);
  const workbook = window.XLSX.utils.book_new();
  const usedNames = new Set();

  // 1. Hoja con la vista/filtro actual
  const viewList = filteredWithTime.length ? filteredWithTime : allWithTime;
  const viewRows = viewList.map((e, i) => buildResultRow(e, i, heatTimes, maxLaps, hasCp));
  window.XLSX.utils.book_append_sheet(
    workbook,
    window.XLSX.utils.json_to_sheet(viewRows),
    safeSheetName('Resultados_Vista', usedNames)
  );

  // 2. Hojas de General Absoluto Masculino y Femenino (respeta heatFilter si se seleccionó uno)
  const baseForAwards = heatFilter === 'all' ? allWithTime : allWithTime.filter(x => x.r.item === heatFilter);
  const maleAll = baseForAwards.filter(x => normalizeGender(x.r.gender) === 'M');
  const femaleAll = baseForAwards.filter(x => normalizeGender(x.r.gender) === 'F');

  if (maleAll.length) {
    window.XLSX.utils.book_append_sheet(
      workbook,
      window.XLSX.utils.json_to_sheet(maleAll.map((e, i) => buildResultRow(e, i, heatTimes, maxLaps, hasCp))),
      safeSheetName('Absoluto_M', usedNames)
    );
  }
  if (femaleAll.length) {
    window.XLSX.utils.book_append_sheet(
      workbook,
      window.XLSX.utils.json_to_sheet(femaleAll.map((e, i) => buildResultRow(e, i, heatTimes, maxLaps, hasCp))),
      safeSheetName('Absoluto_F', usedNames)
    );
  }

  // 3. Una hoja por cada categoría
  const categories = Array.from(new Set(baseForAwards.map(x => x.r.age_group).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b)
  );
  for (const cat of categories) {
    const catEntries = baseForAwards.filter(
      x => x.r.age_group === cat && (!excludeOverall || !x.isOverall)
    );
    if (!catEntries.length) continue;
    window.XLSX.utils.book_append_sheet(
      workbook,
      window.XLSX.utils.json_to_sheet(catEntries.map((e, i) => buildResultRow(e, i, heatTimes, maxLaps, hasCp))),
      safeSheetName(`Cat_${cat}`, usedNames)
    );
  }

  const raceTitle = (state.raceConfig.raceName || 'Carrera').replace(/[^a-zA-Z0-9_-]/g, '_');
  window.XLSX.writeFile(workbook, `Resultados_Premiacion_${raceTitle}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Excel de premiación exportado (${workbook.SheetNames.length} hojas)`);
}

export function exportPodiumPdf() {
  if (!window.jspdf) {
    showToast('No se pudo cargar la librería de PDF. Verifica tu conexión a internet.', true);
    return;
  }

  const heatFilter = document.getElementById('results-heat-select')?.value || 'all';
  const excludeOverall = !!document.getElementById('exclude-overall-chk')?.checked;
  const heatTimes = state.raceConfig.heatStartTimes || {};

  const { allWithTime, hasMultiLaps } = computeResults(state.runners, heatTimes, {
    heatFilter,
    excludeOverall,
    lapsMode: !!state.raceConfig.lapsEnabled
  });

  const scoped = heatFilter === 'all' ? allWithTime : allWithTime.filter(x => x.r.item === heatFilter);
  if (!scoped.length) {
    showToast('No hay tiempos calculados para generar el PDF de podios', true);
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 44;
  let y = 52;

  function ensureSpace(needed) {
    if (y + needed > pageHeight - 44) {
      doc.addPage();
      y = 52;
    }
  }

  if (state.appLogoBase64) {
    try {
      const props = doc.getImageProperties(state.appLogoBase64);
      const scale = Math.min(120 / props.width, 48 / props.height, 1);
      const w = props.width * scale;
      const h = props.height * scale;
      doc.addImage(state.appLogoBase64, props.fileType, pageWidth - marginX - w, 36, w, h);
    } catch (_) {}
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(state.raceConfig.raceName || 'Resultados y Podios Oficiales', marginX, y);
  y += 18;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(95);
  doc.text(
    `Podios de Premiación · Fecha: ${fmtRaceDate(state.raceConfig.raceDate)} · Generado: ${new Date().toLocaleString('es-PA')}`,
    marginX,
    y
  );
  y += 24;
  doc.setTextColor(0);

  function drawSection(title, entries) {
    if (!entries.length) return;
    ensureSpace(34 + entries.length * 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(title, marginX, y);
    y += 5;
    doc.setDrawColor(200);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 15;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    entries.forEach((entry, idx) => {
      const splits = hasMultiLaps ? getRunnerLapSplits(entry.r, heatTimes) : [];
      ensureSpace(splits.length ? 30 : 18);
      const posLabel = `${idx + 1}°`;
      const nameStr = fullName(entry.r) || '(sin nombre)';
      const teamStr = entry.r.team ? ` · ${entry.r.team}` : '';
      const lapStr = hasMultiLaps ? ` · ${entry.lapsCount} v.` : '';
      const penSec = Math.max(0, Number(entry.r.penalty_sec || 0) || 0);
      const penStr = penSec > 0 ? ` (+${penSec}s)` : '';
      const timeStr = msToClock(entry.elapsedMs, true);

      doc.setFont('helvetica', 'bold');
      doc.text(posLabel, marginX, y);
      doc.setFont('helvetica', 'normal');
      doc.text(`#${entry.r.bib}`, marginX + 28, y);
      doc.text(`${nameStr}${teamStr}${lapStr}${penStr}`.slice(0, 56), marginX + 82, y);
      doc.setFont('helvetica', 'bold');
      doc.text(timeStr, pageWidth - marginX, y, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      y += 14;

      if (hasMultiLaps && splits.length) {
        const lapDetails = splits
          .map(sp => {
            const t = sp.splitMs !== null && sp.splitMs >= 0 ? msToClock(sp.splitMs, true) : sp.time;
            return `V${sp.lapNum}: ${t}`;
          })
          .join('  |  ');
        doc.setFontSize(8.5);
        doc.setTextColor(95);
        doc.text(lapDetails.slice(0, 92), marginX + 82, y);
        doc.setTextColor(0);
        doc.setFontSize(10.5);
        y += 13;
      } else {
        y += 3;
      }
    });
    y += 10;
  }

  const heats = Array.from(new Set(scoped.map(x => x.r.item || 'General'))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );

  for (const heat of heats) {
    const group = scoped.filter(x => (x.r.item || 'General') === heat);
    const hasGender = group.some(x => normalizeGender(x.r.gender) === 'M' || normalizeGender(x.r.gender) === 'F');

    if (hasGender) {
      drawSection(`Podio Absoluto Masculino · ${heat}`, group.filter(x => normalizeGender(x.r.gender) === 'M').slice(0, 3));
      drawSection(`Podio Absoluto Femenino · ${heat}`, group.filter(x => normalizeGender(x.r.gender) === 'F').slice(0, 3));
    } else {
      drawSection(`Podio General · ${heat}`, group.slice(0, 5));
    }

    const cats = Array.from(new Set(group.map(x => x.r.age_group).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    for (const cat of cats) {
      const catPool = group.filter(x => x.r.age_group === cat && (!excludeOverall || !x.isOverall));
      if (!catPool.length) continue;
      if (hasGender) {
        drawSection(`Categoría ${cat} (M) · ${heat}`, catPool.filter(x => normalizeGender(x.r.gender) === 'M').slice(0, 3));
        drawSection(`Categoría ${cat} (F) · ${heat}`, catPool.filter(x => normalizeGender(x.r.gender) === 'F').slice(0, 3));
      } else {
        drawSection(`Categoría ${cat} · ${heat}`, catPool.slice(0, 3));
      }
    }
  }

  const raceTitle = (state.raceConfig.raceName || 'Carrera').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Podios_${raceTitle}_${new Date().toISOString().slice(0, 10)}.pdf`);
  showToast('PDF de podios descargado');
}

export function exportEventPdf() {
  if (!window.jspdf) {
    showToast('No se pudo cargar la librería de PDF. Verifica tu conexión a internet.', true);
    return;
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 48;
  let y = 56;

  const counts = { entregado: 0, devuelto: 0 };
  let noRetiradoCount = 0;
  state.runners.forEach(r => {
    if (r.status === 'entregado') counts.entregado++;
    else if (r.status === 'devuelto') counts.devuelto++;
    else noRetiradoCount++;
  });
  const total = state.runners.length;
  const stats = state.raceConfig.eventStats;
  const statsAvailable = !!stats;

  if (state.appLogoBase64) {
    try {
      const props = doc.getImageProperties(state.appLogoBase64);
      const maxW = 140;
      const maxH = 54;
      const scale = Math.min(maxW / props.width, maxH / props.height, 1);
      const w = props.width * scale;
      const h = props.height * scale;
      doc.addImage(state.appLogoBase64, props.fileType, pageWidth - marginX - w, 40, w, h);
    } catch (err) {
      console.warn('No se pudo agregar el logo al PDF:', err);
    }
  }

  function sectionTitle(title) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(title, marginX, y);
    y += 6;
    doc.setDrawColor(200);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 18;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
  }

  function row(label, value) {
    doc.text(String(label), marginX, y);
    doc.setFont('helvetica', 'bold');
    doc.text(String(value), pageWidth - marginX, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    y += 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  if (state.raceConfig.raceName) {
    doc.text(state.raceConfig.raceName, marginX, y);
    y += 22;
    doc.setFontSize(12);
    doc.setTextColor(90);
    doc.text('Reporte del Evento', marginX, y);
    doc.setTextColor(0);
    y += 20;
  } else {
    doc.text('Reporte del Evento', marginX, y);
    y += 22;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(90);
  doc.text('Fecha de la carrera: ' + fmtRaceDate(state.raceConfig.raceDate), marginX, y);
  y += 14;
  doc.text('Generado: ' + new Date().toLocaleString('es-PA'), marginX, y);
  y += 28;
  doc.setTextColor(0);

  sectionTitle('Participantes');
  row('Total de participantes inscritos', total);
  row('Participantes inicialmente registrados', statsAvailable ? stats.baselineTotal : 'N/D');
  row('Registros nuevos', statsAvailable ? stats.newRegistrations : 'N/D');
  row('Cantidad de modificaciones', statsAvailable ? stats.modifications : 'N/D');
  y += 12;

  sectionTitle('Entrega de chips');
  row('Retiraron chip', counts.entregado + counts.devuelto);
  row('No retiraron chip', noRetiradoCount);
  row('   Entregados sin devolver', counts.entregado);
  row('   Devueltos', counts.devuelto);

  if (!statsAvailable) {
    y += 10;
    doc.setFontSize(9);
    doc.setTextColor(180, 60, 40);
    doc.text('Nota: actualiza tu Google Apps Script a la última versión para ver los datos de', marginX, y);
    y += 12;
    doc.text('registros nuevos y modificaciones (Implementar > Administrar implementaciones > Nueva version).', marginX, y);
    doc.setTextColor(0);
  }

  doc.save('Reporte_Evento_' + new Date().toISOString().slice(0, 10) + '.pdf');
  showToast('PDF del evento descargado');
}

export function exportCheckpointToExcel() {
  if (!window.XLSX) {
    showToast('No se pudo cargar la librería de Excel. Verifica tu conexión a internet.', true);
    return;
  }

  const passed = state.runners.filter(r => !!r.checkpoint_time);
  passed.sort((a, b) =>
    (a.checkpoint_timestamp || a.checkpoint_time || '').localeCompare(
      b.checkpoint_timestamp || b.checkpoint_time || ''
    )
  );

  const missingCp = state.runners.filter(r => !r.checkpoint_time && !!(r.arrival_time || r.net_time));

  if (!passed.length && !missingCp.length) {
    showToast('No hay pasos registrados en el Punto de Control para exportar', true);
    return;
  }

  const heatTimes = state.raceConfig.heatStartTimes || {};
  const cpLabel = state.raceConfig.checkpointName || 'Punto de Control';
  const workbook = window.XLSX.utils.book_new();

  if (passed.length) {
    const rows = passed.map((r, idx) => {
      const cpMs = getCheckpointElapsedMs(r, heatTimes);
      const totalMs = getElapsedMs(r, heatTimes);
      const passes = Array.isArray(r.checkpoint_laps) && r.checkpoint_laps.length
        ? r.checkpoint_laps.map(x => x.time).join(' | ')
        : r.checkpoint_time;
      return {
        '#': idx + 1,
        'Dorsal': r.bib,
        'Nombre': fullName(r) || '(sin nombre)',
        'Heat': r.item || '',
        'Categoría': r.age_group || '',
        'Género': r.gender || '',
        'Punto Control': cpLabel,
        'Hora Paso PC': r.checkpoint_time || '',
        'Parcial PC': cpMs !== null && cpMs >= 0 ? msToClock(cpMs, true) : '—',
        'Pasos Registrados': passes,
        'Llegó a Meta': r.arrival_time || r.net_time ? 'Sí' : 'En ruta',
        'Tiempo Total Meta': totalMs !== null && totalMs >= 0 ? msToClock(totalMs, true) : '—'
      };
    });
    window.XLSX.utils.book_append_sheet(workbook, window.XLSX.utils.json_to_sheet(rows), 'Verificados_PC');
  }

  if (missingCp.length) {
    const alertRows = missingCp.map((r, idx) => ({
      '#': idx + 1,
      'Dorsal': r.bib,
      'Nombre': fullName(r) || '(sin nombre)',
      'Heat': r.item || '',
      'Categoría': r.age_group || '',
      'Hora Llegada Meta': r.arrival_time || r.net_time || '',
      'Alerta': 'Llegó a meta sin registro en Punto de Control'
    }));
    window.XLSX.utils.book_append_sheet(workbook, window.XLSX.utils.json_to_sheet(alertRows), 'Alerta_Sin_PC');
  }

  const raceTitle = (state.raceConfig.raceName || 'Carrera').replace(/[^a-zA-Z0-9_-]/g, '_');
  window.XLSX.writeFile(workbook, `Punto_Control_${raceTitle}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Excel de Punto de Control exportado (${passed.length} verificados)`);
}
