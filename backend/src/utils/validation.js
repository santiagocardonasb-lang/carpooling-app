// Reglas de validación compartidas. Viven aquí y no dentro de cada ruta para
// que se puedan probar sin levantar el servidor ni la base de datos, y para
// que registro y recuperación no se desincronicen.

const PASSWORD_MIN = 6;
const PASSWORD_MAX = 200;

/** Devuelve el mensaje de error, o null si la contraseña sirve. */
function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN || pw.length > PASSWORD_MAX)
    return `La contraseña debe tener entre ${PASSWORD_MIN} y ${PASSWORD_MAX} caracteres`;
  if (!/\d/.test(pw))
    return 'La contraseña debe incluir al menos un número';
  return null;
}

// Placa colombiana: LLLNNN (carro) o LLLNNL (moto)
const PLATE_RE = /^[A-Z]{3}[0-9]{3}$|^[A-Z]{3}[0-9]{2}[A-Z]$/;

/** Mayúsculas y sin separadores, para que "abc 123" y "ABC123" sean la misma. */
function normalizePlate(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function isValidPlate(normalized) {
  return PLATE_RE.test(normalized);
}

/** Quita tildes para que "Chia" encuentre "Chía". */
function stripAccents(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Estado de verificación del correo, en tres valores.
 *
 * La regla que importa: lo desconocido nunca se convierte en verificado.
 * Cuando falta la migración la columna no viene, y devolver true ahí ponía
 * una insignia de "correo verificado" sobre cuentas que nadie verificó.
 * Afirmar de menos es aceptable; afirmar de más, no.
 */
function verificationState(raw) {
  if (raw === true)  return true;
  if (raw === false) return false;
  return null;
}

// ── Campos de un viaje ───────────────────────────────────────────────────
// El planificador convierte fecha y hora a timestamp en una consulta que
// recorre todos los viajes. Un solo valor que no se pueda convertir hacía
// fallar esa consulta para todos, así que el formato se exige al guardar.

/** "YYYY-MM-DD" y una fecha que exista en el calendario. */
function isValidDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

/** "HH:MM" en 24 horas, que es lo que envía el selector de hora. */
function isValidTime(v) {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

/** Días de la semana como "1,3,5": dígitos del 0 al 6, sin repetir. */
function isValidDays(v) {
  if (typeof v !== 'string' || !/^[0-6](,[0-6])*$/.test(v)) return false;
  const days = v.split(',');
  return new Set(days).size === days.length;
}

/** Texto no vacío tras recortar. Lo que no es texto no pasa. */
function isNonEmptyText(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

const MAX_SEATS = 8;
const MAX_PRICE = 1_000_000;

/** Cupos: entero entre 1 y 8. */
function isValidSeats(v) {
  const n = Number(v);
  return v !== '' && v !== null && typeof v !== 'boolean' && Number.isInteger(n) && n >= 1 && n <= MAX_SEATS;
}

/** Precio en pesos: número finito, sin negativos y con un tope razonable. */
function isValidPrice(v) {
  const n = Number(v);
  return v !== '' && v !== null && typeof v !== 'boolean' && Number.isFinite(n) && n >= 0 && n <= MAX_PRICE;
}

/** Escapa los comodines de LIKE para que la búsqueda trate % y _ como texto. */
function escapeLike(s) {
  return String(s).replace(/[\\%_]/g, '\\$&');
}

/** Escapa texto para meterlo dentro de HTML (correos). */
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

module.exports = {
  isValidDate, isValidTime, isValidDays, isNonEmptyText,
  isValidSeats, isValidPrice, MAX_SEATS, MAX_PRICE,
  escapeLike, escapeHtml,
  verificationState,
  PASSWORD_MIN, PASSWORD_MAX,
  validatePassword,
  normalizePlate, isValidPlate,
  stripAccents,
};
