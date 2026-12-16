async function createDueDiscoveryReminder(pool, insertNotification, now = new Date()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, discovery_reminder_frequency
       FROM app_users
       WHERE is_active = TRUE AND role IN ('senior', 'aidant')
         AND discovery_reminder_frequency IN ('daily', 'weekly')
         AND discovery_reminder_next_date <= ($1::timestamptz AT TIME ZONE 'Europe/Paris')::date
         AND ($1::timestamptz AT TIME ZONE 'Europe/Paris')::time >= TIME '10:00'
         AND ($1::timestamptz AT TIME ZONE 'Europe/Paris')::time < TIME '18:00'
       ORDER BY discovery_reminder_next_date, id
       LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [now]
    );
    if (!rows.length) {
      await client.query('COMMIT');
      return false;
    }
    const user = rows[0];
    await client.query(
      `UPDATE app_users SET discovery_reminder_next_date =
         ($2::timestamptz AT TIME ZONE 'Europe/Paris')::date +
           CASE WHEN discovery_reminder_frequency = 'daily' THEN 1 ELSE 7 END
       WHERE id = $1`,
      [user.id, now]
    );
    await client.query(
      `DELETE FROM app_notifications notification
       WHERE notification.user_id = $1 AND notification.notification_type = 'discovery_reminder'
         AND EXISTS (SELECT 1 FROM app_notification_deliveries delivery
           WHERE delivery.notification_id = notification.id AND delivery.status IN ('queued', 'processing'))`,
      [user.id]
    );
    await insertNotification(client, user.id, 'discovery_reminder', 'Découvrir l’application',
      'Prenez un moment pour découvrir l’application, si vous le souhaitez.', null, null);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function startDiscoveryReminderWorker(pool, insertNotification) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 100; count++) {
        if (!await createDueDiscoveryReminder(pool, insertNotification)) break;
      }
    } catch (error) {
      console.error('Préparation des rappels de découverte impossible :', error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 60 * 1000);
  timer.unref();
  return timer;
}

module.exports = { createDueDiscoveryReminder, startDiscoveryReminderWorker };
