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
