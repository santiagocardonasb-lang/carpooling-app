const express = require('express');
const { query } = require('../db');
const auth = require('../middleware/auth');
const { caps } = require('../utils/schema');
const { noticeHours, isLate } = require('../utils/cancellation');
const { paging } = require('../utils/paging');
const {
  stripAccents, escapeLike, isNonEmptyText,
  isValidDate, isValidTime, isValidDays, isValidSeats, isValidPrice,
} = require('../utils/validation');

const router = express.Router();

// Búsqueda pública de viajes
// Órdenes permitidos. Lista blanca a propósito: el criterio entra en el SQL
// como texto, así que no puede venir del cliente sin filtrar.
const SORTS = {
  time:   'r.date ASC NULLS LAST, r.time ASC',
  price:  'r.price ASC, r.time ASC',
  rating: 'driver_rating DESC, r.time ASC',
  seats:  'r.seats_available DESC, r.time ASC',
  recent: 'r.created_at DESC',
};

router.get('/', async (req, res) => {
  const { origin, destination, date, vehicle_type, max_price } = req.query;
  const { limit, offset } = paging(req, { def: 50, max: 100 });
  // hasOwn y no SORTS[...] a secas: con "constructor" o "toString" el objeto
  // devolvía un miembro heredado y la consulta fallaba con un 500.
  const sort = Object.hasOwn(SORTS, req.query.sort) ? SORTS[req.query.sort] : SORTS.time;

  let sql = `
    SELECT r.*,
           u.name as driver_name,
           u.car_brand, u.car_color, u.car_plate,
           COALESCE(
             (SELECT ROUND(AVG(rt.rating)::numeric, 1)::float
              FROM ratings rt WHERE rt.ratee_id = u.id), 0
           ) as driver_rating,
           (SELECT COUNT(*)::int FROM ratings rt WHERE rt.ratee_id = u.id) as driver_rating_count
    FROM rides r
    JOIN users u ON r.driver_id = u.id
    WHERE r.status = 'active' AND r.seats_available > 0
  `;
  // El teléfono del conductor no va en esta consulta: la búsqueda es pública
  // y no exige sesión. Quien reserva lo recibe en sus reservas confirmadas.
  const params = [];
  let idx = 1;

  // translate() en SQL hace lo mismo del lado de la base: mapea cada carácter
  // acentuado a su versión sin tilde antes de comparar.
  const ACCENTS_FROM = 'áéíóúüñÁÉÍÓÚÜÑ';
  const ACCENTS_TO   = 'aeiouunAEIOUUN';

  if (origin) {
    sql += ` AND LOWER(translate(r.origin, $${idx}, $${idx+1})) LIKE $${idx+2}`;
    params.push(ACCENTS_FROM, ACCENTS_TO, `%${escapeLike(stripAccents(origin))}%`);
    idx += 3;
  }
  if (destination) {
    sql += ` AND LOWER(translate(r.destination, $${idx}, $${idx+1})) LIKE $${idx+2}`;
    params.push(ACCENTS_FROM, ACCENTS_TO, `%${escapeLike(stripAccents(destination))}%`);
    idx += 3;
  }
  if (vehicle_type) {
    sql += ` AND r.vehicle_type = $${idx++}`;
    params.push(vehicle_type);
  }
  if (max_price !== undefined && max_price !== '' && !isNaN(Number(max_price))) {
    sql += ` AND r.price <= $${idx++}`;
    params.push(Number(max_price));
  }

  try {
    if (date) {
      const d = new Date(date + 'T12:00:00Z');
      const dayOfWeek = d.getUTCDay();
      // El día de un viaje recurrente se filtra en SQL y no en JS: filtrarlo
      // después del LIMIT devolvería páginas incompletas. days_of_week es
      // "1,2,3", así que se envuelve en comas para que ",3," no case con
      // ",13," ni con ",30,".
      sql += ` AND (
        (r.is_recurring = 0 AND r.date = $${idx++})
        OR (r.is_recurring = 1 AND r.days_of_week IS NOT NULL
            AND ',' || r.days_of_week || ',' LIKE '%,' || $${idx++} || ',%')
      )`;
      params.push(date, String(dayOfWeek));
      const result = await query(
        sql + ` ORDER BY ${sort} LIMIT $${idx++} OFFSET $${idx++}`,
        [...params, limit, offset]
      );
      return res.json(result.rows);
    }

    sql += ` ORDER BY ${sort} LIMIT $${idx++} OFFSET $${idx++}`;
    const result = await query(sql, [...params, limit, offset]);
    res.json(result.rows);
  } catch (err) {
    console.error('rides GET:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Viajes del conductor autenticado
router.get('/my', auth, async (req, res) => {
  const { limit, offset } = paging(req, { def: 100, max: 200 });
  try {
    const result = await query(`
      SELECT r.*,
        (SELECT COUNT(*) FROM bookings b WHERE b.ride_id = r.id AND b.status = 'pending')   as pending_requests,
        (SELECT COUNT(*) FROM bookings b WHERE b.ride_id = r.id AND b.status = 'confirmed') as confirmed_passengers
      FROM rides r
      WHERE r.driver_id = $1
      ORDER BY r.created_at DESC
      LIMIT $2 OFFSET $3
    `, [req.user.id, limit, offset]);
    res.json(result.rows);
  } catch (err) {
    console.error('rides my:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Todas las solicitudes de reserva de los viajes activos del conductor
router.get('/my/requests', auth, async (req, res) => {
  try {
    const result = await query(`
      SELECT b.*, u.name as passenger_name, u.phone as passenger_phone, u.email as passenger_email,
             r.origin, r.destination, r.time, r.date, r.is_recurring, r.days_of_week
      FROM bookings b
      JOIN rides r ON b.ride_id = r.id
      JOIN users u ON b.passenger_id = u.id
      WHERE r.driver_id = $1 AND r.status = 'active' AND b.status IN ('pending','confirmed','in_progress')
      ORDER BY
        CASE b.status
          WHEN 'pending'     THEN 0
          WHEN 'in_progress' THEN 1
          WHEN 'confirmed'   THEN 2
          ELSE 3
        END,
        b.created_at DESC
    `, [req.user.id]);
    res.json(result.rows);
  } catch (err) {
    console.error('rides my/requests:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Solicitudes de un viaje específico
router.get('/:id/requests', auth, async (req, res) => {
  try {
    const rideRes = await query('SELECT * FROM rides WHERE id=$1', [req.params.id]);
    const ride = rideRes.rows[0];
    if (!ride) return res.status(404).json({ error: 'Viaje no encontrado' });
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'No autorizado' });

    const result = await query(`
      SELECT b.*, u.name as passenger_name, u.phone as passenger_phone, u.email as passenger_email
      FROM bookings b
      JOIN users u ON b.passenger_id = u.id
      WHERE b.ride_id = $1
      ORDER BY b.created_at ASC
      LIMIT 200
    `, [req.params.id]);
    res.json(result.rows);
  } catch (err) {
    console.error('rides/:id/requests:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

/**
 * Valida el cuerpo de crear o editar un viaje. Devuelve los campos con error,
 * o null si todo sirve.
 *
 * Comprueba tipo y formato, no solo presencia. Antes un número en `origin`
 * hacía que `.trim()` lanzara fuera del try y tumbara el proceso, y una hora
 * como "x" quedaba guardada y rompía la consulta del planificador para todos.
 */
function invalidRideFields(body) {
  const { origin, destination, date, time, seats, price, description, vehicle_type, is_recurring, days_of_week } = body;
  const bad = {};
  if (!isNonEmptyText(origin))      bad.origin = true;
  if (!isNonEmptyText(destination)) bad.destination = true;
  if (!isValidTime(time))           bad.time = true;
  if (!isValidSeats(seats))         bad.seats = true;
  if (!isValidPrice(price))         bad.price = true;
  if (is_recurring) {
    if (!isValidDays(days_of_week)) bad.days_of_week = true;
  } else if (!isValidDate(date)) {
    bad.date = true;
  }
  if (description != null && typeof description !== 'string') bad.description = true;
  if (vehicle_type != null && !['car', 'moto'].includes(vehicle_type)) bad.vehicle_type = true;
  return Object.keys(bad).length ? bad : null;
}

// Crear viaje
router.post('/', auth, async (req, res) => {
  const { origin, destination, date, time, seats, price, description, vehicle_type, is_recurring, days_of_week } = req.body;

  const missingFields = invalidRideFields(req.body);
  if (missingFields)
    return res.status(400).json({ error: 'Revisa los campos marcados', fields: missingFields });

  try {
    const result = await query(`
      INSERT INTO rides (driver_id, origin, destination, date, time, seats, seats_available,
                         price, description, vehicle_type, is_recurring, days_of_week)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING *
    `, [
      req.user.id, origin.trim(), destination.trim(),
      is_recurring ? null : (date || null),
      time, Number(seats), Number(seats), Number(price),
      description?.trim() || null,
      vehicle_type || 'car',
      is_recurring ? 1 : 0,
      is_recurring ? days_of_week : null,
    ]);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('rides POST:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Editar viaje
router.put('/:id', auth, async (req, res) => {
  try {
    const rideRes = await query('SELECT * FROM rides WHERE id=$1', [req.params.id]);
    const ride = rideRes.rows[0];
    if (!ride) return res.status(404).json({ error: 'Viaje no encontrado' });
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'No autorizado' });
    if (ride.status !== 'active') return res.status(400).json({ error: 'No se puede editar un viaje cancelado' });

    const { origin, destination, date, time, seats, price, description, vehicle_type, is_recurring, days_of_week } = req.body;

    const missingFields = invalidRideFields(req.body);
    if (missingFields)
      return res.status(400).json({ error: 'Revisa los campos marcados', fields: missingFields });

    const confirmedRes = await query(
      "SELECT COALESCE(SUM(seats),0) as total FROM bookings WHERE ride_id=$1 AND status IN ('pending','confirmed')",
      [req.params.id]
    );
    const confirmedSeats = parseInt(confirmedRes.rows[0].total, 10);
    const newSeats = Number(seats);
    if (newSeats < confirmedSeats)
      return res.status(400).json({ error: `No puedes reducir los asientos por debajo de las reservas actuales (${confirmedSeats})` });

    const result = await query(`
      UPDATE rides
      SET origin=$1, destination=$2, date=$3, time=$4, seats=$5, seats_available=$6,
          price=$7, description=$8, vehicle_type=$9, is_recurring=$10, days_of_week=$11
      WHERE id=$12
      RETURNING *
    `, [
      origin.trim(), destination.trim(),
      is_recurring ? null : (date || null),
      time, newSeats, newSeats - confirmedSeats,
      Number(price), description?.trim() || null,
      vehicle_type || 'car', is_recurring ? 1 : 0, is_recurring ? days_of_week : null,
      req.params.id,
    ]);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('rides PUT:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Cancelar viaje
router.delete('/:id', auth, async (req, res) => {
  try {
    const rideRes = await query('SELECT * FROM rides WHERE id=$1', [req.params.id]);
    const ride = rideRes.rows[0];
    if (!ride) return res.status(404).json({ error: 'Viaje no encontrado' });
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'No autorizado' });

    // Pasajeros con reservas activas para notificar
    const activeRes = await query(
      "SELECT id, passenger_id FROM bookings WHERE ride_id=$1 AND status IN ('pending','confirmed')",
      [req.params.id]
    );

    // Registrar quién canceló y con cuánta antelación: sin esto, un
    // conductor que cancela sobre la hora se ve igual que uno que avisó ayer.
    const notice = noticeHours(ride.date, ride.time);

    await query("UPDATE rides SET status='cancelled' WHERE id=$1", [req.params.id]);
    if (caps.cancelMetadata) {
      await query(
        `UPDATE bookings
         SET status='cancelled', cancelled_by='driver', cancelled_at=NOW(), cancel_notice_hours=$2
         WHERE ride_id=$1 AND status IN ('pending','confirmed')`,
        [req.params.id, notice]
      );
    } else {
      await query(
        "UPDATE bookings SET status='cancelled' WHERE ride_id=$1 AND status IN ('pending','confirmed')",
        [req.params.id]
      );
    }

    for (const b of activeRes.rows) {
      await query(
        'INSERT INTO notifications (user_id, type, title, message, related_id) VALUES ($1,$2,$3,$4,$5)',
        [
          b.passenger_id, 'ride_cancelled',
          'Viaje cancelado',
          isLate(notice)
            ? `El conductor canceló el viaje ${ride.origin} → ${ride.destination} a última hora. Busca otra opción cuanto antes.`
            : `El conductor canceló el viaje ${ride.origin} → ${ride.destination}. Tu reserva fue cancelada automáticamente.`,
          b.id,
        ]
      );
    }

    res.json({ message: 'Viaje cancelado' });
  } catch (err) {
    console.error('rides DELETE:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

module.exports = router;
