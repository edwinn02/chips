import { PANAMA_TIME_ZONE } from './config.js';
import { norm, normalizeGender } from './utils.js';

export function panamaParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PANAMA_TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(date);

  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = p.value;
  }
  if (out.hour === '24') out.hour = '00';
  const ms = date.getMilliseconds();
  out.ms = String(ms).padStart(3, '0');
  out.cc = String(Math.floor(ms / 10)).padStart(2, '0');
  return out;
}

export function sanitizeTime(t) {
  if (!t) return '';
  const str = String(t).trim();
  if (!str) return '';

  // Si es un ISO string completo con zona/fecha (ej: 2026-08-07T14:30:00.450-05:00)
  if (str.includes('T') && (str.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(str))) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const p = panamaParts(d);
      return d.getMilliseconds() > 0 ? `${p.hour}:${p.minute}:${p.second}.${p.cc}` : `${p.hour}:${p.minute}:${p.second}`;
    }
  }

  // Detectar AM / PM (case-insensitive, soporta PM, AM, p.m., a.m.)
  const isPM = /p\.?m\.?/i.test(str);
  const isAM = /a\.?m\.?/i.test(str);

  const timeMatch = str.match(/(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?/);
  if (timeMatch) {
    let h = parseInt(timeMatch[1], 10);
    const m = timeMatch[2].padStart(2, '0');
    const s = timeMatch[3] ? timeMatch[3].padStart(2, '0') : '00';

    if (isPM && h < 12) h += 12;
    if (isAM && h === 12) h = 0;

    const base = `${String(h).padStart(2, '0')}:${m}:${s}`;
    if (timeMatch[4] !== undefined) {
      const frac = timeMatch[4].length === 3 ? timeMatch[4] : (timeMatch[4] + '00').slice(0, 2);
      return `${base}.${frac}`;
    }
    return base;
  }
  return str;
}

export function timeStrToMs(t) {
  if (!t) return null;
  const clean = sanitizeTime(t);
  const match = clean.match(/^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{2,3}))?$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3]);
  let fracMs = 0;
  if (match[4]) {
    fracMs = match[4].length === 3 ? Number(match[4]) : Number(match[4]) * 10;
  }
  if ([h, m, s, fracMs].some(isNaN)) return null;
  return ((h * 3600 + m * 60 + s) * 1000) + fracMs;
}

export function timeStrToSeconds(t) {
  const ms = timeStrToMs(t);
  return ms === null ? null : ms / 1000;
}

export function officialNow(serverClockOffsetMs = 0) {
  return new Date(Date.now() + serverClockOffsetMs);
}

export function nowTimeStr(serverClockOffsetMs = 0, withCentis = true) {
  const p = panamaParts(officialNow(serverClockOffsetMs));
  return withCentis ? `${p.hour}:${p.minute}:${p.second}.${p.cc}` : `${p.hour}:${p.minute}:${p.second}`;
}

export function officialTimestamp(serverClockOffsetMs = 0) {
  const p = panamaParts(officialNow(serverClockOffsetMs));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${p.ms}-05:00`;
}

export function msToClock(totalMs, showCentis = true) {
  if (totalMs === null || totalMs === undefined || isNaN(totalMs)) return '—';
  if (totalMs < 0) return '⚠ Llegada anterior a salida';
  const clamped = Math.round(totalMs);
  const totalSec = Math.floor(clamped / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const base = [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
  if (!showCentis) return base;
  const remMs = clamped % 1000;
  if (remMs % 10 !== 0) {
    return `${base}.${String(remMs).padStart(3, '0')}`;
  }
  const cc = String(Math.floor(remMs / 10)).padStart(2, '0');
  return `${base}.${cc}`;
}

export function secondsToClock(totalSeconds, showCentis = false) {
  if (totalSeconds === null || totalSeconds === undefined || isNaN(totalSeconds)) return '—';
  return msToClock(totalSeconds * 1000, showCentis);
}

function findHeatStart(item, heatStartTimes) {
  if (!heatStartTimes) return null;
  if (heatStartTimes[item]) return heatStartTimes[item];
  const target = norm(item).toLowerCase();
  if (!target) return null;
  for (const key in heatStartTimes) {
    if (norm(key).toLowerCase() === target) return heatStartTimes[key];
  }
  return null;
}

export function getElapsedMs(runner, heatStartTimes) {
  if (!runner) return null;

  const hasMultiLapRecords = Array.isArray(runner.laps) && runner.laps.length > 1;

  // Prioridad 1: tiempo neto directo del Cronómetro (siempre que no haya múltiples vueltas registradas en Llegadas)
  if (runner.net_time && !hasMultiLapRecords) {
    const netMs = timeStrToMs(runner.net_time);
    if (netMs !== null && netMs >= 0) return netMs;
  }

  const latestArrival =
    Array.isArray(runner.laps) && runner.laps.length
      ? runner.laps[runner.laps.length - 1].time
      : runner.arrival_time;
  if (!latestArrival) return null;

  const heatStart = findHeatStart(runner.item, heatStartTimes);
  if (!heatStart) return null;

  const arrivalMs = timeStrToMs(latestArrival);
  const startMs = timeStrToMs(heatStart);
  if (arrivalMs === null || startMs === null) return null;

  let diff = arrivalMs - startMs;
  if (diff < 0) {
    // Solo ajustar +24h si el inicio fue de noche (>=18:00) y la llegada fue de madrugada (<=06:00)
    if (startMs >= 18 * 3600 * 1000 && arrivalMs <= 6 * 3600 * 1000) {
      diff += 24 * 3600 * 1000;
    } else {
      return diff;
    }
  }
  const penSec = Math.max(0, Number(runner.penalty_sec || 0) || 0);
  return diff + Math.round(penSec * 1000);
}

export function getCheckpointElapsedMs(runner, heatStartTimes) {
  if (!runner) return null;
  const cpTime =
    Array.isArray(runner.checkpoint_laps) && runner.checkpoint_laps.length
      ? runner.checkpoint_laps[runner.checkpoint_laps.length - 1].time
      : runner.checkpoint_time;
  if (!cpTime) return null;

  const heatStart = findHeatStart(runner.item, heatStartTimes);
  if (!heatStart) return null;

  const cpMs = timeStrToMs(cpTime);
  const startMs = timeStrToMs(heatStart);
  if (cpMs === null || startMs === null) return null;

  let diff = cpMs - startMs;
  if (diff < 0) {
    if (startMs >= 18 * 3600 * 1000 && cpMs <= 6 * 3600 * 1000) {
      diff += 24 * 3600 * 1000;
    } else {
      return diff;
    }
  }
  return diff;
}

export function getCheckpointVerificationStatus(runner) {
  if (!runner) return 'pending';
  const hasCp = !!(runner.checkpoint_time || (Array.isArray(runner.checkpoint_laps) && runner.checkpoint_laps.length));
  if (hasCp) return 'verified';
  const hasFinish = !!(runner.arrival_time || runner.net_time || (Array.isArray(runner.laps) && runner.laps.length));
  return hasFinish ? 'missing_cp' : 'pending';
}

export function getElapsedSeconds(runner, heatStartTimes) {
  const ms = getElapsedMs(runner, heatStartTimes);
  return ms === null ? null : ms / 1000;
}

/**
 * Calcula tiempo acumulado y tiempo parcial (split) de cada vuelta de un corredor.
 */
export function getRunnerLapSplits(runner, heatStartTimes) {
  const laps = Array.isArray(runner && runner.laps) && runner.laps.length
    ? runner.laps
    : (runner && runner.arrival_time ? [{ time: runner.arrival_time, timestamp: runner.arrival_timestamp || '' }] : []);
  if (!laps.length) return [];

  const heatStart = findHeatStart(runner.item, heatStartTimes);
  const startMs = heatStart ? timeStrToMs(heatStart) : null;

  let prevCumMs = 0;
  let prevClockMs = null;

  return laps.map((lap, idx) => {
    const lapClockMs = timeStrToMs(lap.time);
    let cumMs = null;
    let splitMs = null;

    if (startMs !== null && lapClockMs !== null) {
      let diff = lapClockMs - startMs;
      if (diff < 0 && startMs >= 18 * 3600 * 1000 && lapClockMs <= 6 * 3600 * 1000) {
        diff += 24 * 3600 * 1000;
      }
      cumMs = diff;
      splitMs = idx === 0 ? cumMs : (cumMs - prevCumMs);
      prevCumMs = cumMs;
    } else if (lapClockMs !== null && prevClockMs !== null) {
      let step = lapClockMs - prevClockMs;
      if (step < 0 && prevClockMs >= 18 * 3600 * 1000 && lapClockMs <= 6 * 3600 * 1000) {
        step += 24 * 3600 * 1000;
      }
      splitMs = step;
    }
    prevClockMs = lapClockMs;

    return {
      lapNum: idx + 1,
      time: lap.time,
      timestamp: lap.timestamp || '',
      cumMs,
      splitMs
    };
  });
}

/**
 * Calcula posiciones en milisegundos/centésimas y marca el Top 3 Absoluto (M y F)
 * separado por prueba/heat (`item`). En modo vueltas ordena por mayor cantidad de vueltas
 * y luego menor tiempo total acumulado.
 */
export function computeResults(runners, heatStartTimes, filters = {}) {
  const {
    heatFilter = 'all',
    catFilter = 'all',
    genderFilter = 'all',
    teamFilter = 'all',
    excludeOverall = false,
    lapsMode = false
  } = filters;

  const withTime = [];
  const pending = [];

  for (const r of runners) {
    const elapsedMs = getElapsedMs(r, heatStartTimes);
    const lapsCount = Array.isArray(r.laps) && r.laps.length
      ? r.laps.length
      : (r.arrival_time || r.net_time ? 1 : 0);

    if (elapsedMs !== null && elapsedMs >= 0) {
      withTime.push({ r, elapsedMs, elapsed: elapsedMs / 1000, lapsCount, isOverall: false });
    } else {
      pending.push(r);
    }
  }

  const hasMultiLaps = lapsMode || withTime.some(x => x.lapsCount > 1);

  withTime.sort((a, b) => {
    if (hasMultiLaps && b.lapsCount !== a.lapsCount) {
      return b.lapsCount - a.lapsCount;
    }
    if (a.elapsedMs !== b.elapsedMs) return a.elapsedMs - b.elapsedMs;
    return (a.r.arrival_timestamp || a.r.arrival_time || '').localeCompare(
      b.r.arrival_timestamp || b.r.arrival_time || ''
    );
  });

  if (excludeOverall) {
    const byItem = new Map();
    for (const entry of withTime) {
      const key = entry.r.item || '__default__';
      if (!byItem.has(key)) byItem.set(key, []);
      byItem.get(key).push(entry);
    }
    for (const group of byItem.values()) {
      const maleWinners = group.filter(x => normalizeGender(x.r.gender) === 'M').slice(0, 3);
      const femaleWinners = group.filter(x => normalizeGender(x.r.gender) === 'F').slice(0, 3);
      for (const winner of [...maleWinners, ...femaleWinners]) {
        winner.isOverall = true;
      }
    }
  }

  let filteredWithTime = withTime;
  let filteredPending = pending;

  if (heatFilter !== 'all') {
    filteredWithTime = filteredWithTime.filter(x => x.r.item === heatFilter);
    filteredPending = filteredPending.filter(r => r.item === heatFilter);
  }
  if (catFilter !== 'all' && catFilter !== 'absoluto') {
    filteredWithTime = filteredWithTime.filter(
      x => x.r.age_group === catFilter && (!excludeOverall || !x.isOverall)
    );
    filteredPending = filteredPending.filter(r => r.age_group === catFilter);
  }
  if (genderFilter !== 'all') {
    filteredWithTime = filteredWithTime.filter(x => normalizeGender(x.r.gender) === genderFilter);
    filteredPending = filteredPending.filter(r => normalizeGender(r.gender) === genderFilter);
  }
  if (teamFilter !== 'all') {
    filteredWithTime = filteredWithTime.filter(x => x.r.team === teamFilter);
    filteredPending = filteredPending.filter(r => r.team === teamFilter);
  }

  return { filteredWithTime, filteredPending, allWithTime: withTime, hasMultiLaps };
}
