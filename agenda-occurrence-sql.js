function resolveAgendaOccurrenceSql(localTimestamp, timeZone) {
  return `(SELECT candidate.instant
    FROM (SELECT ${localTimestamp} AS wall_time, ${timeZone} AS zone) agenda_input
    CROSS JOIN LATERAL (VALUES
      (agenda_input.wall_time, 0),
      (agenda_input.wall_time + INTERVAL '1 hour', 1)
    ) target(wall_time, shifted)
    CROSS JOIN LATERAL (VALUES (target.wall_time AT TIME ZONE agenda_input.zone)) seed(instant)
    CROSS JOIN (VALUES (-48), (-24), (-12), (0), (12), (24), (48)) sample(hours)
    CROSS JOIN LATERAL (VALUES (seed.instant + sample.hours * INTERVAL '1 hour')) nearby(instant)
    CROSS JOIN LATERAL (VALUES (
      (target.wall_time - ((nearby.instant AT TIME ZONE agenda_input.zone)
                         - (nearby.instant AT TIME ZONE 'UTC'))) AT TIME ZONE 'UTC'
    )) candidate(instant)
    WHERE candidate.instant AT TIME ZONE agenda_input.zone = target.wall_time
    ORDER BY target.shifted, candidate.instant
    LIMIT 1)`;
}

function personalOccurrencesQuery(source, viewerTimeZone = "'Europe/Paris'") {
  const zone = "COALESCE(recurrence_timezone, 'Europe/Paris')";
  const originalDay = `COALESCE(birth_date, recurrence_start_date, (starts_at AT TIME ZONE ${zone})::date)`;
  const originalTime = `CASE WHEN birth_date IS NOT NULL THEN (starts_at AT TIME ZONE 'Europe/Paris')::time
    ELSE COALESCE(recurrence_local_time, (starts_at AT TIME ZONE ${zone})::time) END`;
  const localTime = `day::date + ${originalTime}`;
  const converted = resolveAgendaOccurrenceSql(localTime, 'recurrence_timezone');
  const birthday = resolveAgendaOccurrenceSql(localTime, viewerTimeZone);
  return `WITH originals AS (${source}),
    occurrences AS (
      SELECT originals.*, CASE WHEN birth_date IS NOT NULL THEN ${birthday}
        WHEN recurrence = 'none' OR day::date = ${originalDay} THEN starts_at
        WHEN recurrence_timezone IS NULL THEN (${localTime}) AT TIME ZONE 'Europe/Paris'
        ELSE ${converted}
        END AS occurrence_at
      FROM originals
      CROSS JOIN LATERAL generate_series(
        ($2::date - 2)::timestamp,
        ($3::date + 1)::timestamp,
        INTERVAL '1 day'
      ) day
      WHERE day::date >= ${originalDay} AND (
        (recurrence = 'none' AND day::date = ${originalDay})
        OR (recurrence = 'weekly' AND (day::date - ${originalDay}) % 7 = 0)
        OR (recurrence IN ('monthly', 'yearly')
          AND (recurrence = 'monthly' OR EXTRACT(MONTH FROM day) = EXTRACT(MONTH FROM ${originalDay}))
          AND EXTRACT(DAY FROM day) = LEAST(
            EXTRACT(DAY FROM ${originalDay}),
            EXTRACT(DAY FROM (date_trunc('month', day) + INTERVAL '1 month - 1 day'))
          ))
      )
    )
    SELECT * FROM occurrences
    WHERE occurrence_at IS NULL
      OR (occurrence_at >= $2::date::timestamp AT TIME ZONE ${viewerTimeZone}
          AND occurrence_at < $3::date::timestamp AT TIME ZONE ${viewerTimeZone})
    ORDER BY occurrence_at`;
}

module.exports = { personalOccurrencesQuery, resolveAgendaOccurrenceSql };
