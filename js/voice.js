import { stripAccents } from './utils.js';

const UNITS = {
  uno: 1, un: 1, una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9
};

const TEENS_TWENTIES = {
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veintiuno: 21, veintiun: 21, veintiuna: 21,
  veintidos: 22,
  veintitres: 23,
  veinticuatro: 24,
  veinticinco: 25,
  veintiseis: 26,
  veintisiete: 27,
  veintiocho: 28,
  veintinueve: 29
};

const TENS = {
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  sesenta: 60,
  setenta: 70,
  ochenta: 80,
  noventa: 90
};

const HUNDREDS = {
  cien: 100,
  ciento: 100,
  doscientos: 200, doscientas: 200,
  trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400,
  quinientos: 500, quinientas: 500,
  seiscientos: 600, seiscientas: 600,
  setecientos: 700, setecientas: 700,
  ochocientos: 800, ochocientas: 800,
  novecientos: 900, novecientas: 900
};

/**
 * Extrae dorsales y comandos de voz desde una transcripción en español.
 * Soporta dígitos ("104, 218"), palabras ("ciento veinticuatro", "treinta y cinco"),
 * ceros a la izquierda ("cero quince" -> "015") y comandos ("tiempo", "detener").
 */
export function parseVoiceTranscript(rawTranscript) {
  const clean = stripAccents(rawTranscript || '');
  if (!clean) return { bibs: [], command: null };

  // Separar puntuación conservando alfanuméricos y separadores de palabras
  const tokens = clean
    .replace(/[#.,;:/\\()¡!¿?'"-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const bibs = [];
  let current = null; // número acumulado actual
  let lastRank = Infinity; // 4=mil, 3=centena, 2=decena/veintena, 1=unidad
  let leadingZeros = 0;
  let pendingConjunction = false;

  function flushCurrent(resetZeros = false) {
    if (current !== null && current > 0) {
      const prefix = leadingZeros > 0 ? '0'.repeat(leadingZeros) : '';
      bibs.push(prefix + String(current));
      leadingZeros = 0;
    } else if (resetZeros) {
      leadingZeros = 0;
    }
    current = null;
    lastRank = Infinity;
    pendingConjunction = false;
  }

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    // Secuencia numérica directa (ej: "104", "015")
    if (/^\d+$/.test(tok)) {
      if (current !== null) flushCurrent();
      if (/^0+$/.test(tok)) {
        leadingZeros += tok.length;
      } else {
        const prefix = leadingZeros > 0 ? '0'.repeat(leadingZeros) : '';
        bibs.push(prefix + tok);
        leadingZeros = 0;
      }
      pendingConjunction = false;
      continue;
    }

    if (tok === 'cero') {
      if (current !== null) flushCurrent();
      leadingZeros++;
      pendingConjunction = false;
      continue;
    }

    // "y" solo une decena + unidad (ej: "treinta y cinco"); si no, separa dorsales ("104 y 218")
    if (tok === 'y') {
      if (current !== null && lastRank === 2 && current % 10 === 0 && current >= 30) {
        pendingConjunction = true;
      } else {
        flushCurrent();
      }
      continue;
    }

    if (tok === 'mil') {
      if (current !== null && current > 0 && current < 100 && lastRank < 4) {
        current = current * 1000;
        lastRank = 4;
      } else {
        flushCurrent();
        current = 1000;
        lastRank = 4;
      }
      pendingConjunction = false;
      continue;
    }

    if (HUNDREDS[tok] !== undefined) {
      const val = HUNDREDS[tok];
      if (current !== null && lastRank > 3) {
        current += val;
      } else {
        flushCurrent();
        current = val;
      }
      // "cien" es siempre 100 exacto (en español 120 se dice "ciento veinte", no "cien veinte")
      lastRank = tok === 'cien' ? 1 : 3;
      pendingConjunction = false;
      continue;
    }

    if (TENS[tok] !== undefined) {
      const val = TENS[tok];
      if (current !== null && lastRank > 2) {
        current += val;
      } else {
        flushCurrent();
        current = val;
      }
      lastRank = 2;
      pendingConjunction = false;
      continue;
    }

    if (TEENS_TWENTIES[tok] !== undefined) {
      const val = TEENS_TWENTIES[tok];
      if (current !== null && lastRank > 2) {
        current += val;
      } else {
        flushCurrent();
        current = val;
      }
      lastRank = 1;
      pendingConjunction = false;
      continue;
    }

    if (UNITS[tok] !== undefined) {
      const val = UNITS[tok];
      if (current !== null && (lastRank > 2 || (lastRank === 2 && pendingConjunction))) {
        current += val;
        lastRank = 1;
      } else {
        flushCurrent();
        current = val;
        lastRank = 1;
      }
      pendingConjunction = false;
      continue;
    }

    // Cualquier otra palabra corta la secuencia numérica actual
    flushCurrent(true);
  }

  flushCurrent(true);

  // Comandos manos libres (solo si no hubo dorsales en la frase)
  let command = null;
  if (!bibs.length) {
    const joined = tokens.join(' ');
    if (
      joined === 'detener' ||
      joined === 'parar' ||
      joined.includes('detener dictado') ||
      joined.includes('parar dictado') ||
      joined.includes('apagar microfono') ||
      joined.includes('detener voz')
    ) {
      command = 'stop';
    } else if (
      joined === 'tiempo' ||
      joined === 'marca' ||
      joined === 'ya' ||
      joined === 'capturar' ||
      joined.includes('capturar tiempo') ||
      joined.includes('sin dorsal')
    ) {
      command = 'capture';
    }
  }

  return { bibs, command };
}

/**
 * Resta del inicio de `bibs` los dígitos que ya fueron confirmados en el mismo
 * segmento de reconocimiento (`committedDigits`), para que cuando Chrome/Android
 * concatena "1" -> "12" -> "123" entre pausas cortas, solo devuelva el dorsal nuevo ("2", "3").
 */
export function consumeCommittedPrefix(bibs, committedDigits = '') {
  if (!Array.isArray(bibs) || !bibs.length) return [];
  const prefix = String(committedDigits || '');
  if (!prefix) return [...bibs];

  let pos = 0;
  const remaining = [];

  for (const raw of bibs) {
    const token = String(raw || '');
    if (!token) continue;

    if (pos >= prefix.length) {
      remaining.push(token);
      continue;
    }

    const leftPrefix = prefix.slice(pos);
    if (leftPrefix.startsWith(token)) {
      // Este dorsal completo ya fue registrado antes en la misma frase
      pos += token.length;
    } else if (token.startsWith(leftPrefix)) {
      // Google pegó el dorsal nuevo al anterior (ej: "1" ya confirmado + "2" -> "12")
      const suffix = token.slice(leftPrefix.length);
      pos = prefix.length;
      if (suffix && !/^0+$/.test(suffix)) {
        remaining.push(suffix);
      }
    } else {
      // El motor de voz reescribió la frase; dejar el resto para que el deduplicador filtre
      pos = prefix.length;
      remaining.push(token);
    }
  }

  return remaining;
}

/**
 * Si el motor de voz pegó varios dorsales pequeños en una sola cadena sin pausa
 * (ej. "123" cuando la carrera solo tiene dorsales de 1-2 dígitos y "123" no existe),
 * separa los dígitos cuando todos existen en la base cargada.
 */
export function unglueBibAgainstRoster(bib, runners = []) {
  const clean = String(bib || '').trim();
  if (!clean || !Array.isArray(runners) || !runners.length) return [clean].filter(Boolean);
  if (!/^\d{2,4}$/.test(clean)) return [clean];

  const bibNumSet = new Set();
  let maxDigits = 0;
  for (const r of runners) {
    const rb = String((r && r.bib) || '').trim();
    if (/^\d+$/.test(rb)) {
      const normalized = String(parseInt(rb, 10));
      bibNumSet.add(normalized);
      if (normalized.length > maxDigits) maxDigits = normalized.length;
    }
  }

  const asNum = String(parseInt(clean, 10));
  if (bibNumSet.has(asNum)) return [clean];

  // Solo separar si excede la longitud máxima de dorsales de la carrera
  // y cada dígito individual corresponde a un corredor real en la base
  if (clean.length > maxDigits) {
    const chars = clean.split('');
    if (chars.every(ch => ch !== '0' && bibNumSet.has(ch))) {
      return chars;
    }
  }

  return [clean];
}

/**
 * Filtro anti-eco / repetición corta por dorsal (ej. 4 segundos).
 */
export function createVoiceDeduplicator(cooldownMs = 4000) {
  const recent = new Map();
  return {
    shouldAccept(bib, nowMs = Date.now()) {
      const key = String(bib || '').trim().replace(/^0+(?=\d)/, '');
      if (!key) return false;
      const prev = recent.get(key);
      if (prev !== undefined && nowMs - prev < cooldownMs) {
        return false;
      }
      recent.set(key, nowMs);
      // Limpieza ligera para mantener el mapa acotado
      if (recent.size > 120) {
        for (const [k, ts] of recent.entries()) {
          if (nowMs - ts >= cooldownMs) recent.delete(k);
        }
      }
      return true;
    },
    reset() {
      recent.clear();
    }
  };
}
