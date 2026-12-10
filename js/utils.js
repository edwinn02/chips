const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escapeHtml(value) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch]);
}

export function norm(s) {
  return (s === undefined || s === null) ? '' : String(s).trim();
}

export function stripAccents(s) {
  return norm(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function fullName(r) {
  const n = norm(r && r.name);
  const s = norm(r && r.surname);
  return (n + ' ' + s).trim();
}

export function cssSafe(s) {
  return String(s).replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function toBool(v) {
  return v === true || v === 'true';
}

export function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'op-' + Date.now() + '-' + Math.random().toString(16).slice(2);
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return (
    d.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ' ' +
    d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })
  );
}

/**
 * Formatea una fecha calendario (YYYY-MM-DD) sin desplazamiento por zona horaria UTC.
 */
export function fmtRaceDate(dateStr) {
  if (!dateStr) return 'Sin fecha configurada';
  const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const localDate = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return localDate.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  return fmtDate(dateStr);
}

export function normalizeGender(gender) {
  const g = stripAccents(gender).toUpperCase();
  if (g === 'M' || g === 'MASCULINO' || g === 'MALE' || g === 'HOMBRE') return 'M';
  if (g === 'F' || g === 'FEMENINO' || g === 'FEMALE' || g === 'MUJER') return 'F';
  return norm(gender).toUpperCase();
}

export function isNoRetirado(r) {
  return r.status !== 'entregado' && r.status !== 'devuelto';
}

export function matchesRunnerSearch(runner, rawQuery) {
  const q = stripAccents(rawQuery);
  if (!q) return true;
  const fields = [
    fullName(runner),
    runner.bib,
    runner.epc,
    runner.id_card
  ];
  return fields.some(f => stripAccents(f).includes(q));
}
