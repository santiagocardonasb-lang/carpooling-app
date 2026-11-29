// Pruebas de los arreglos de la auditoría de seguridad. Todas usan módulos
// puros: no levantan el servidor ni tocan la base de datos.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  isValidDate, isValidTime, isValidDays, isNonEmptyText,
  isValidSeats, isValidPrice, escapeLike, escapeHtml,
} = require('../src/utils/validation');
const { rateLimit, sanitizeBody } = require('../src/middleware/security');

describe('campos de un viaje', () => {
  test('la fecha debe existir en el calendario', () => {
    assert.equal(isValidDate('2026-11-28'), true);
    assert.equal(isValidDate('2026-02-30'), false);
    assert.equal(isValidDate('28/11/2026'), false);
    assert.equal(isValidDate(20261128), false);
  });

  test('la hora va en formato de 24 horas', () => {
    assert.equal(isValidTime('07:30'), true);
    assert.equal(isValidTime('23:59'), true);
    assert.equal(isValidTime('24:00'), false);
    assert.equal(isValidTime('x'), false);
    assert.equal(isValidTime(730), false);
  });

  test('los días son del 0 al 6 sin repetir', () => {
    assert.equal(isValidDays('1,3,5'), true);
    assert.equal(isValidDays('1,1'), false);
    assert.equal(isValidDays('7'), false);
    assert.equal(isValidDays(['1']), false);
  });

  test('el texto no puede ser otro tipo ni estar vacío', () => {
    assert.equal(isNonEmptyText('Fusagasugá'), true);
    assert.equal(isNonEmptyText('   '), false);
    assert.equal(isNonEmptyText(123), false);
    assert.equal(isNonEmptyText({}), false);
  });

  test('los cupos son enteros entre 1 y 8', () => {
    assert.equal(isValidSeats('3'), true);
    assert.equal(isValidSeats(8), true);
    assert.equal(isValidSeats(9), false);
    assert.equal(isValidSeats(2.5), false);
    assert.equal(isValidSeats(0), false);
    assert.equal(isValidSeats(true), false);
  });

  test('el precio no puede ser negativo ni infinito', () => {
    assert.equal(isValidPrice('25000'), true);
    assert.equal(isValidPrice(0), true);
    assert.equal(isValidPrice(-1), false);
    assert.equal(isValidPrice(Infinity), false);
    assert.equal(isValidPrice(''), false);
  });
});

describe('escapes', () => {
  test('los comodines de LIKE se buscan como texto', () => {
    assert.equal(escapeLike('50%_off'), '50\\%\\_off');
    assert.equal(escapeLike('a\\b'), 'a\\\\b');
  });

  test('el HTML se escapa en los correos', () => {
    assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
    assert.equal(escapeHtml(`"Ana" & 'Luis'`), '&quot;Ana&quot; &amp; &#39;Luis&#39;');
  });
});

/** Ejecuta un middleware con una petición falsa y devuelve el estado de respuesta. */
function run(mw, req) {
  let status = 200;
  let passed = false;
  const res = {
    setHeader() {},
    status(code) { status = code; return this; },
    json() { return this; },
  };
  mw(req, res, () => { passed = true; });
  return { status, passed };
}

describe('sanitizeBody', () => {
  test('rechaza arreglos y objetos en los campos', () => {
    assert.equal(run(sanitizeBody, { body: { description: ['x'.repeat(10)] } }).status, 400);
    assert.equal(run(sanitizeBody, { body: { origin: { a: 1 } } }).status, 400);
    assert.equal(run(sanitizeBody, { body: [1, 2] }).status, 400);
  });

  test('deja pasar texto, números, booleanos y null', () => {
    const r = run(sanitizeBody, { body: { origin: 'Chía', seats: 3, is_recurring: false, days_of_week: null } });
    assert.equal(r.passed, true);
  });
});

describe('rateLimit', () => {
  test('mayúsculas y barra final cuentan como la misma ruta', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    const req = (path) => ({ ip: '1.1.1.1', path });
    assert.equal(run(limiter, req('/login')).passed, true);
    assert.equal(run(limiter, req('/LOGIN')).passed, true);
    assert.equal(run(limiter, req('/login/')).status, 429);
  });

  test('cada cliente tiene su propio cupo', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    assert.equal(run(limiter, { ip: '1.1.1.1', path: '/login' }).passed, true);
    assert.equal(run(limiter, { ip: '2.2.2.2', path: '/login' }).passed, true);
  });
});
