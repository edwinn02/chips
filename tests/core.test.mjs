import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  escapeHtml,
  stripAccents,
  matchesRunnerSearch,
  fmtRaceDate,
  normalizeGender
} from '../js/utils.js';
import {
  sanitizeTime,
  timeStrToMs,
  timeStrToSeconds,
  msToClock,
  secondsToClock,
  panamaParts,
  getElapsedMs,
  getElapsedSeconds,
  getCheckpointElapsedMs,
  getCheckpointVerificationStatus,
  getRunnerLapSplits,
  computeResults
} from '../js/timing.js';
import { buildHeaderMap, validateImportRows } from '../js/importer.js';
import {
  formatStopwatchMs,
  getEffectiveLapMs,
  findRunnerByBib,
  getDuplicateBibKeys,
  computeRoundRankings
} from '../js/ui/cronometro.js';
import { runnersCacheKeyFor, configCacheKeyFor, revCacheKeyFor, parseRunnerLaps } from '../js/state.js';
import {
  parseVoiceTranscript,
  consumeCommittedPrefix,
  unglueBibAgainstRoster,
  createVoiceDeduplicator
} from '../js/voice.js';

test('escapeHtml protege contra XSS y comillas en nombres', () => {
  assert.equal(escapeHtml("O'Connor"), 'O&#39;Connor');
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(escapeHtml('A & B'), 'A &amp; B');
  assert.equal(escapeHtml(null), '');
});

test('matchesRunnerSearch ignora tildes y busca por nombre, cédula, dorsal y EPC', () => {
  const runner = {
    bib: '0123',
    name: 'José María',
    surname: "Peña O'Connor",
    epc: 'E280116060000209',
    id_card: '8-912-3456'
  };
  assert.equal(stripAccents('José Peña'), 'jose pena');
  assert.equal(matchesRunnerSearch(runner, 'jose'), true);
  assert.equal(matchesRunnerSearch(runner, 'PENA'), true);
  assert.equal(matchesRunnerSearch(runner, '8-912-3456'), true);
  assert.equal(matchesRunnerSearch(runner, '0123'), true);
  assert.equal(matchesRunnerSearch(runner, 'e280116'), true);
  assert.equal(matchesRunnerSearch(runner, 'inexistente'), false);
});

test('fmtRaceDate conserva el día exacto sin corrimiento UTC', () => {
  const formatted = fmtRaceDate('2026-08-01');
  assert.match(formatted, /01/);
  assert.match(formatted, /2026/);
  assert.equal(fmtRaceDate(''), 'Sin fecha configurada');
});

test('panamaParts formatea medianoche como 00 y nunca 24', () => {
  // 2026-08-01T05:00:05Z equivale a 00:00:05 en Panamá (UTC-5)
  const parts = panamaParts(new Date('2026-08-01T05:00:05Z'));
  assert.equal(parts.year, '2026');
  assert.equal(parts.month, '08');
  assert.equal(parts.day, '01');
  assert.equal(parts.hour, '00');
  assert.equal(parts.minute, '00');
  assert.equal(parts.second, '05');
});

test('utilidades de tiempo, centésimas y cruce de medianoche', () => {
  assert.equal(sanitizeTime('7:05'), '07:05:00');
  assert.equal(sanitizeTime('7:05:12.4'), '07:05:12.40');
  assert.equal(sanitizeTime('2:15:30 PM'), '14:15:30');
  assert.equal(sanitizeTime('12:05 a.m.'), '00:05:00');
  assert.equal(sanitizeTime('1899-12-30T07:15:32.789'), '07:15:32.789');
  assert.equal(timeStrToMs('01:02:03.45'), 3723450);
  assert.equal(timeStrToMs('00:01:14.285'), 74285);
  assert.equal(timeStrToSeconds('01:02:03'), 3723);
  assert.equal(msToClock(3723450, true), '01:02:03.45');
  assert.equal(msToClock(74285, true), '00:01:14.285');
  assert.equal(msToClock(-5000, true), '⚠ Llegada anterior a salida');
  assert.equal(secondsToClock(3723), '01:02:03');

  const heatStartTimes = { '5K': '07:00:00.25', 'NOCTURNA': '23:50:00.00' };
  assert.equal(getElapsedMs({ item: '5K', arrival_time: '07:01:24.60' }, heatStartTimes), 84350);
  assert.equal(getElapsedMs({ item: 'SinHeat', net_time: '00:01:14.285' }, {}), 74285);
  assert.equal(msToClock(getElapsedMs({ item: '5K', arrival_time: '07:01:24.60' }, heatStartTimes), true), '00:01:24.35');
  assert.equal(getElapsedMs({ item: '5K', arrival_time: '06:55:00.00' }, heatStartTimes) < 0, true);
  assert.equal(getElapsedSeconds({ item: 'NOCTURNA', arrival_time: '00:10:00' }, heatStartTimes), 1200);
});

test('computeResults ordena por centésimas y filtra por heat/pareja', () => {
  const heatStartTimes = { 'Pareja 1': '08:00:00.00', 'Pareja 2': '08:05:00.00' };
  const runners = [
    { bib: '10', item: 'Pareja 1', gender: 'M', age_group: 'Libre', arrival_time: '08:01:12.40' },
    { bib: '11', item: 'Pareja 1', gender: 'M', age_group: 'Libre', arrival_time: '08:01:12.15' },
    { bib: '20', item: 'Pareja 2', gender: 'M', age_group: 'Libre', arrival_time: '08:06:10.05' }
  ];

  const all = computeResults(runners, heatStartTimes, { heatFilter: 'all' });
  assert.deepEqual(all.filteredWithTime.map(x => x.r.bib), ['20', '11', '10']);

  const p1 = computeResults(runners, heatStartTimes, { heatFilter: 'Pareja 1' });
  assert.deepEqual(p1.filteredWithTime.map(x => x.r.bib), ['11', '10']);
});

test('computeResults calcula Top 3 Absoluto por separado en cada prueba/heat', () => {
  const heatStartTimes = { '5K': '07:00:00', '10K': '07:00:00' };
  const runners = [
    // 5K Masculino (4 corredores en Cat A)
    { bib: '1', item: '5K', gender: 'M', age_group: '18-29', arrival_time: '07:16:00' },
    { bib: '2', item: '5K', gender: 'Masculino', age_group: '18-29', arrival_time: '07:17:00' },
    { bib: '3', item: '5K', gender: 'M', age_group: '18-29', arrival_time: '07:18:00' },
    { bib: '4', item: '5K', gender: 'M', age_group: '18-29', arrival_time: '07:19:00' },
    // 10K Masculino (4 corredores en Cat 10K-A)
    { bib: '11', item: '10K', gender: 'M', age_group: '10K 18-29', arrival_time: '07:35:00' },
    { bib: '12', item: '10K', gender: 'M', age_group: '10K 18-29', arrival_time: '07:36:00' },
    { bib: '13', item: '10K', gender: 'M', age_group: '10K 18-29', arrival_time: '07:37:00' },
    { bib: '14', item: '10K', gender: 'M', age_group: '10K 18-29', arrival_time: '07:38:00' }
  ];

  // En categoría 10K 18-29 con excludeOverall=true, deben excluirse 11, 12 y 13 (Top 3 de 10K), quedando 14 como #1
  const res10k = computeResults(runners, heatStartTimes, {
    catFilter: '10K 18-29',
    genderFilter: 'M',
    excludeOverall: true
  });
  assert.deepEqual(res10k.filteredWithTime.map(x => x.r.bib), ['14']);

  // En categoría 18-29 (5K), deben excluirse 1, 2 y 3 (Top 3 de 5K), quedando 4 como #1
  const res5k = computeResults(runners, heatStartTimes, {
    catFilter: '18-29',
    genderFilter: 'M',
    excludeOverall: true
  });
  assert.deepEqual(res5k.filteredWithTime.map(x => x.r.bib), ['4']);
  assert.equal(normalizeGender('Femenino'), 'F');
});

test('formatStopwatchMs y findRunnerByBib resuelven dorsales exactos y con ceros a la izquierda', () => {
  assert.equal(formatStopwatchMs(0), '00:00:00.000');
  assert.equal(formatStopwatchMs(9428), '00:00:09.428');
  assert.equal(formatStopwatchMs(3723005), '01:02:03.005');

  const sample = [
    { bib: '015', name: 'Carlos', surname: 'Pérez' },
    { bib: '7', name: 'María', surname: 'López' }
  ];
  assert.equal(findRunnerByBib('015', sample)?.name, 'Carlos');
  assert.equal(findRunnerByBib('15', sample)?.name, 'Carlos');
  assert.equal(findRunnerByBib('007', sample)?.name, 'María');
  assert.equal(findRunnerByBib('999', sample), null);

  // Mismo dorsal en distinta ronda (R1 y R2) NO es duplicado; repetido en la misma ronda sí lo es
  const dups = getDuplicateBibKeys([
    { bib: '15', round: 1 },
    { bib: '015', round: 1 },
    { bib: '15', round: 2 },
    { bib: '7', round: 1 }
  ]);
  assert.equal(dups.has('1::15'), true);
  assert.equal(dups.has('2::15'), false);
  assert.equal(dups.has('1::7'), false);

  assert.equal(getEffectiveLapMs({ totalMs: 74285, penaltySec: 0 }), 74285);
  assert.equal(getEffectiveLapMs({ totalMs: 74285, penaltySec: 10 }), 84285);
  assert.equal(getEffectiveLapMs({ totalMs: 74285, penaltySec: 2.5 }), 76785);
  assert.equal(getElapsedMs({ item: '5K', arrival_time: '07:01:00.00', penalty_sec: 15 }, { '5K': '07:00:00.00' }), 75000);

  // Ranking por rondas: Mejor ronda vs Suma total
  const multiLaps = [
    { id: '1', bib: '15', round: 1, totalMs: 65000, penaltySec: 0 },
    { id: '2', bib: '15', round: 2, totalMs: 55000, penaltySec: 0 }, // mejor=55s, suma=120s
    { id: '3', bib: '7', round: 1, totalMs: 58000, penaltySec: 0 },
    { id: '4', bib: '7', round: 2, totalMs: 59000, penaltySec: 0 }   // mejor=58s, suma=117s
  ];
  const byBest = computeRoundRankings(multiLaps, sample, 'best');
  assert.deepEqual(byBest.rounds, [1, 2]);
  assert.equal(byBest.rows[0].bib, '015'); // #15 gana por mejor ronda (55s < 58s)

  const bySum = computeRoundRankings(multiLaps, sample, 'sum');
  assert.equal(bySum.rows[0].bib, '7');    // #7 gana por suma total (117s < 120s)
});

test('Modo Vueltas calcula parciales por vuelta y ordena por más vueltas y menor tiempo total', () => {
  const heatStartTimes = { 'Circuito': '08:00:00.00' };
  const lapsA = parseRunnerLaps(JSON.stringify([
    { time: '08:10:00.00' },
    { time: '08:21:00.00' },
    { time: '08:31:30.00' }
  ]));
  const lapsB = parseRunnerLaps(JSON.stringify([
    { time: '08:09:00.00' },
    { time: '08:19:00.00' }
  ]));
  const lapsC = parseRunnerLaps(JSON.stringify([
    { time: '08:10:30.00' },
    { time: '08:20:30.00' },
    { time: '08:30:45.00' }
  ]));

  const rA = { bib: '1', item: 'Circuito', gender: 'M', age_group: 'Elite', arrival_time: '08:31:30.00', laps: lapsA };
  const rB = { bib: '2', item: 'Circuito', gender: 'M', age_group: 'Elite', arrival_time: '08:19:00.00', laps: lapsB };
  const rC = { bib: '3', item: 'Circuito', gender: 'M', age_group: 'Elite', arrival_time: '08:30:45.00', laps: lapsC };

  const splitsA = getRunnerLapSplits(rA, heatStartTimes);
  assert.equal(splitsA.length, 3);
  assert.equal(splitsA[0].splitMs, 600000);  // 10:00
  assert.equal(splitsA[1].splitMs, 660000);  // 11:00
  assert.equal(splitsA[2].splitMs, 630000);  // 10:30

  const ranked = computeResults([rA, rB, rC], heatStartTimes, { lapsMode: true });
  assert.equal(ranked.hasMultiLaps, true);
  // #3 (3 vueltas, 30:45) > #1 (3 vueltas, 31:30) > #2 (2 vueltas, 19:00)
  assert.deepEqual(ranked.filteredWithTime.map(x => x.r.bib), ['3', '1', '2']);
});

test('Claves de caché multi-carrera conservan compatibilidad con default y aíslan carreras nuevas', () => {
  assert.equal(runnersCacheKeyFor('default'), 'chip_runners_cache_v2');
  assert.equal(runnersCacheKeyFor('c_abc'), 'chip_runners_cache_v2_c_abc');
  assert.equal(configCacheKeyFor('default'), 'chip_config_cache_v2');
  assert.equal(configCacheKeyFor('c_abc'), 'chip_config_cache_v2_c_abc');
  assert.equal(revCacheKeyFor('default'), 'chip_data_rev_v3');
  assert.equal(revCacheKeyFor('c_abc'), 'chip_data_rev_v3_c_abc');
});

test('validateImportRows detecta alias en español y duplicados de dorsal/EPC', () => {
  const map = buildHeaderMap(['Dorsal', 'Nombre', 'Apellido', 'Cédula', 'Chip', 'Categoría']);
  assert.equal(map.bib, 'Dorsal');
  assert.equal(map.id_card, 'Cédula');
  assert.equal(map.epc, 'Chip');
  assert.equal(map.age_group, 'Categoría');

  const ok = validateImportRows([
    { Dorsal: '101', Nombre: 'Ana', Chip: 'AAA1' },
    { Dorsal: '102', Nombre: 'Luis', Chip: 'AAA2' }
  ]);
  assert.equal(ok.error, undefined);
  assert.equal(ok.mappedRows.length, 2);

  const dup = validateImportRows([
    { Dorsal: '101', Nombre: 'Ana', Chip: 'AAA1' },
    { Dorsal: '101', Nombre: 'Luis', Chip: 'AAA1' }
  ]);
  assert.match(dup.error, /1 dorsal\(es\) y 1 EPC duplicado\(s\)/);
});

test('CodigoAppsScript.gs tiene sintaxis JavaScript válida', () => {
  const gsPath = path.resolve(process.cwd(), 'CodigoAppsScript.gs');
  const source = fs.readFileSync(gsPath, 'utf8');
  assert.doesNotThrow(() => new vm.Script(source, { filename: 'CodigoAppsScript.gs' }));
});

test('Todos los archivos listados en service-worker.js y manifest.webmanifest existen con mayúsculas/minúsculas exactas', () => {
  const root = process.cwd();
  const swSource = fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8');
  const match = swSource.match(/const APP_SHELL = \[([\s\S]*?)\];/);
  assert.ok(match, 'APP_SHELL debe existir en service-worker.js');

  const assets = [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(a => a !== './');
  assert.ok(assets.length >= 10, 'APP_SHELL debe listar todos los módulos estáticos');

  for (const rel of assets) {
    const cleanRel = rel.replace(/^\.\//, '');
    const full = path.join(root, cleanRel);
    assert.ok(fs.existsSync(full), `Falta archivo en disco: ${rel}`);
    // Verificar coincidencia exacta de case (requisito de GitHub Pages / Linux)
    const dir = path.dirname(full);
    const base = path.basename(full);
    const actualEntries = fs.readdirSync(dir);
    assert.ok(actualEntries.includes(base), `Mayúsculas/minúsculas no coinciden para ${rel}`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.start_url, './index.html');
  assert.ok(fs.readdirSync(root).includes('index.html'));
});

test('Todos los imports relativos en js/ resuelven a archivos reales con case exacto', () => {
  const root = process.cwd();
  const jsFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) jsFiles.push(full);
    }
  }
  walk(path.join(root, 'js'));
  assert.ok(jsFiles.length >= 10);

  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    for (const match of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), match[1]);
      assert.ok(fs.existsSync(target), `Import roto en ${path.relative(root, file)}: ${match[1]}`);
      const actualEntries = fs.readdirSync(path.dirname(target));
      assert.ok(actualEntries.includes(path.basename(target)), `Case incorrecto en ${path.relative(root, file)}: ${match[1]}`);
    }
  }
});

test('Todos los getElementById estáticos en js/ existen en index.html y no hay handlers inline', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal(/\sonclick\s*=/.test(html), false, 'index.html no debe contener onclick inline');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const jsFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) jsFiles.push(full);
    }
  }
  walk(path.join(root, 'js'));

  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    for (const match of src.matchAll(/getElementById\(['"]([a-zA-Z0-9_-]+)['"]\)/g)) {
      assert.ok(
        htmlIds.has(match[1]),
        `ID #${match[1]} usado en ${path.relative(root, file)} no existe en index.html`
      );
    }
  }

  // Verificar sintaxis de service-worker.js
  const swSrc = fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(swSrc, { filename: 'service-worker.js' }));
});

test('parseVoiceTranscript interpreta dorsales hablados en español, dígitos, ceros y comandos', () => {
  assert.deepEqual(parseVoiceTranscript('104'), { bibs: ['104'], command: null });
  assert.deepEqual(parseVoiceTranscript('104, 218 y 305'), { bibs: ['104', '218', '305'], command: null });
  assert.deepEqual(parseVoiceTranscript('dorsal ciento veinticuatro'), { bibs: ['124'], command: null });
  assert.deepEqual(parseVoiceTranscript('pasa treinta y cinco y cuarenta y dos'), { bibs: ['35', '42'], command: null });
  assert.deepEqual(parseVoiceTranscript('cien veinte'), { bibs: ['100', '20'], command: null });
  assert.deepEqual(parseVoiceTranscript('ciento veinte'), { bibs: ['120'], command: null });
  assert.deepEqual(parseVoiceTranscript('cero quince'), { bibs: ['015'], command: null });
  assert.deepEqual(parseVoiceTranscript('dos mil cinco'), { bibs: ['2005'], command: null });
  assert.deepEqual(parseVoiceTranscript('tiempo'), { bibs: [], command: 'capture' });
  assert.deepEqual(parseVoiceTranscript('detener dictado'), { bibs: [], command: 'stop' });
  assert.deepEqual(parseVoiceTranscript('vamos equipo animo'), { bibs: [], command: null });

  const dedup = createVoiceDeduplicator(4000);
  assert.equal(dedup.shouldAccept('104', 1000), true);
  assert.equal(dedup.shouldAccept('104', 2500), false);
  assert.equal(dedup.shouldAccept('0104', 3000), false);
  assert.equal(dedup.shouldAccept('218', 3000), true);
  assert.equal(dedup.shouldAccept('104', 5500), true);

  // Evitar concatenación cuando Chrome pega "1" -> "12" -> "123" entre pausas cortas
  assert.deepEqual(consumeCommittedPrefix(['1'], ''), ['1']);
  assert.deepEqual(consumeCommittedPrefix(['12'], '1'), ['2']);
  assert.deepEqual(consumeCommittedPrefix(['123'], '12'), ['3']);
  assert.deepEqual(consumeCommittedPrefix(['123'], '123'), []);
  assert.deepEqual(consumeCommittedPrefix(['15', '23'], '15'), ['23']);
  assert.deepEqual(consumeCommittedPrefix(['1523'], '15'), ['23']);

  // Separar dígitos pegados contra la base cuando "123" excede el rango real de la carrera
  const smallRoster = [{ bib: '1' }, { bib: '2' }, { bib: '3' }, { bib: '15' }];
  assert.deepEqual(unglueBibAgainstRoster('123', smallRoster), ['1', '2', '3']);
  assert.deepEqual(unglueBibAgainstRoster('15', smallRoster), ['15']);

  const bigRoster = [{ bib: '1' }, { bib: '2' }, { bib: '3' }, { bib: '123' }];
  assert.deepEqual(unglueBibAgainstRoster('123', bigRoster), ['123']);
});

test('Punto de Control calcula tiempo parcial y detecta corredores que llegaron sin PC', () => {
  const heatStartTimes = { '5K': '07:00:00.00', 'NOCTURNA': '23:50:00.00' };
  const verified = { bib: '10', item: '5K', checkpoint_time: '07:12:30.25', arrival_time: '07:25:00.00' };
  const missingCp = { bib: '11', item: '5K', checkpoint_time: '', arrival_time: '07:22:00.00' };
  const pending = { bib: '12', item: '5K', checkpoint_time: '', arrival_time: '' };
  const midnight = { bib: '13', item: 'NOCTURNA', checkpoint_time: '00:05:00.00', arrival_time: '' };

  assert.equal(getCheckpointVerificationStatus(verified), 'verified');
  assert.equal(getCheckpointVerificationStatus(missingCp), 'missing_cp');
  assert.equal(getCheckpointVerificationStatus(pending), 'pending');
  assert.equal(getCheckpointVerificationStatus(midnight), 'verified');

  assert.equal(getCheckpointElapsedMs(verified, heatStartTimes), 750250);
  assert.equal(msToClock(getCheckpointElapsedMs(verified, heatStartTimes), true), '00:12:30.25');
  assert.equal(getCheckpointElapsedMs(missingCp, heatStartTimes), null);
  assert.equal(getCheckpointElapsedMs(midnight, heatStartTimes), 900000);
});
