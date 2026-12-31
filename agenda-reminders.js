const { resolveAgendaOccurrenceSql } = require('./agenda-occurrence-sql');

const eventZone = "COALESCE(event.recurrence_timezone, 'Europe/Paris')";
const eventStartDay = `COALESCE(event.recurrence_start_date, (event.starts_at AT TIME ZONE ${eventZone})::date)`;
const eventStartTime = `COALESCE(event.recurrence_local_time, (event.starts_at AT TIME ZONE ${eventZone})::time)`;
const localOccurrence = `day::date + ${eventStartTime}`;
const zonedOccurrence = resolveAgendaOccurrenceSql(localOccurrence, 'event.recurrence_timezone');

async function createDueAgendaReminder(pool, insertNotification, now = new Date()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT event.id, event.owner_user_id, event.title, occurrence.occurrence_at,
              COALESCE(owner.agenda_timezone, 'Europe/Paris') AS display_timezone
       FROM app_personal_events event
       JOIN app_users owner ON owner.id = event.owner_user_id AND owner.is_active = TRUE
       CROSS JOIN LATERAL (
         SELECT CASE WHEN event.recurrence = 'none'
                    OR day::date = ${eventStartDay}
                  THEN event.starts_at
                  WHEN event.recurrence_timezone IS NULL THEN (${localOccurrence}) AT TIME ZONE 'Europe/Paris'
                  ELSE ${zonedOccurrence}
                END AS occurrence_at
         FROM generate_series(
           (($1::timestamptz AT TIME ZONE ${eventZone})::date
             - CASE WHEN event.recurrence_timezone IS NULL THEN 0 ELSE 2 END)::timestamp,
           ((($1::timestamptz + INTERVAL '24 hours') AT TIME ZONE ${eventZone})::date
             + CASE WHEN event.recurrence_timezone IS NULL THEN 0 ELSE 2 END)::timestamp,
           INTERVAL '1 day'
         ) day
         WHERE day::date >= ${eventStartDay} AND (
           (event.recurrence = 'none' AND day::date = ${eventStartDay})
           OR (event.recurrence = 'weekly' AND (day::date - ${eventStartDay}) % 7 = 0)
           OR (event.recurrence IN ('monthly', 'yearly')
             AND (event.recurrence = 'monthly' OR EXTRACT(MONTH FROM day) = EXTRACT(MONTH FROM ${eventStartDay}))
             AND EXTRACT(DAY FROM day) = LEAST(
               EXTRACT(DAY FROM ${eventStartDay}),
               EXTRACT(DAY FROM (date_trunc('month', day) + INTERVAL '1 month - 1 day'))
             ))
         )
       ) occurrence
       WHERE event.reminder_minutes IN (60, 120, 480, 720, 1440)
         AND (occurrence.occurrence_at IS NULL OR (
           occurrence.occurrence_at > $1::timestamptz
           AND occurrence.occurrence_at <= $1::timestamptz + event.reminder_minutes * INTERVAL '1 minute'
           AND event.reminder_last_occurrence IS DISTINCT FROM occurrence.occurrence_at))
       ORDER BY occurrence.occurrence_at NULLS LAST, event.id
       LIMIT 1
       FOR UPDATE OF event SKIP LOCKED
       FOR SHARE OF owner`,
      [now]
    );
    if (!rows.length) {
      await client.query('COMMIT');
      return false;
    }
    const event = rows[0];
    if (!event.occurrence_at) throw new Error('Une occurrence reste impossible après le changement d’heure.');
    const reminderTime = new Intl.DateTimeFormat('fr-FR', {
      timeZone: event.display_timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    const parts = Object.fromEntries(reminderTime.formatToParts(new Date(event.occurrence_at))
      .filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    const when = `${parts.day}/${parts.month}/${parts.year} à ${parts.hour}:${parts.minute}`;
    const zoneLabel = event.display_timezone === 'Europe/Paris' ? 'heure de Paris' : event.display_timezone;
    const notificationId = await insertNotification(client, event.owner_user_id, 'agenda_reminder',
      'Rappel de rendez-vous', `Votre rendez-vous « ${event.title} » est prévu le ${when} (${zoneLabel}).`, 'personal_event', event.id);
    await client.query(
      'UPDATE app_personal_events SET reminder_last_occurrence = $2, reminder_last_notification_id = $3 WHERE id = $1',
      [event.id, event.occurrence_at, notificationId]
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function startAgendaReminderWorker(pool, insertNotification) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 100; count++) {
        if (!await createDueAgendaReminder(pool, insertNotification)) break;
      }
    } catch (error) {
      console.error('Envoi des rappels de rendez-vous impossible :', error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 60 * 1000);
  timer.unref();
  return timer;
}

module.exports = { createDueAgendaReminder, startAgendaReminderWorker };
