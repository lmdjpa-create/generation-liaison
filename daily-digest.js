async function sendNextDailyDigest(pool, sendEmail, now = new Date()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT account.id, account.name, account.email,
              (SELECT count(*)::integer FROM app_notifications item
               WHERE item.user_id = account.id AND item.read_at IS NULL) AS unread,
              to_char($1::timestamptz AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS today
       FROM app_users account
       WHERE account.is_active = TRUE AND account.daily_digest_enabled = TRUE
         AND account.email IS NOT NULL
         AND ($1::timestamptz AT TIME ZONE 'Europe/Paris')::time >= TIME '08:00'
         AND (account.daily_digest_last_sent IS NULL
              OR account.daily_digest_last_sent < ($1::timestamptz AT TIME ZONE 'Europe/Paris')::date)
       ORDER BY account.id
       LIMIT 1
       FOR UPDATE OF account SKIP LOCKED`,
      [now]
    );
    if (!rows.length) {
      await client.query('COMMIT');
      return false;
    }
    const account = rows[0];
    if (account.unread > 0) {
      try {
        await sendEmail(account.email, {
          name: account.name, unread: account.unread,
          idempotencyKey: `daily-digest-${account.id}-${account.today}`
        });
      } catch (error) {
        console.error('Résumé quotidien non envoyé :', error.message);
      }
    }
    await client.query('UPDATE app_users SET daily_digest_last_sent = $2::date WHERE id = $1',
      [account.id, account.today]);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function startDailyDigestWorker(pool, sendEmail) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 200; count++) {
        if (!await sendNextDailyDigest(pool, sendEmail)) break;
      }
    } catch (error) {
      console.error('Envoi des résumés quotidiens impossible :', error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 10 * 60 * 1000);
  timer.unref();
  return timer;
}

module.exports = { sendNextDailyDigest, startDailyDigestWorker };
