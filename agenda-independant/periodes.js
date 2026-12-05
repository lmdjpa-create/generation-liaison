'use strict';

(function (root) {
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }
  function parsePeriods(value) {
    const ranges = [];
    let unknown = false;
    for (const period of value.split('|')) {
      const match = period.match(/^(\d{4}-\d{2}-\d{2})<->(\d{4}-\d{2}-\d{2})$/u);
      if (!match || !validDate(match[1]) || !validDate(match[2]) || match[1] > match[2]) {
        unknown = true;
      } else {
        ranges.push([match[1], match[2]]);
      }
    }
    return { ranges, unknown };
  }
  function periodDay(value) {
    const { ranges, unknown } = parsePeriods(value);
    return !unknown && ranges.length === 1 && ranges[0][0] === ranges[0][1] ? ranges[0][0] : '';
  }
  function formatPeriods(value) {
    return value.split('|').map(period => {
      const match = period.match(/^(\d{4})-(\d{2})-(\d{2})<->(\d{4})-(\d{2})-(\d{2})$/u);
      if (!match) return period;
      const start = `${match[3]}/${match[2]}/${match[1]}`;
      const end = `${match[6]}/${match[5]}/${match[4]}`;
      return start === end ? start : `${start} au ${end}`;
    }).join(' ; ');
  }
  function boundsDay(start, end) {
    if (!/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(start) || !/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(end)) return '';
    const day = start.slice(0, 10);
    return validDate(day) && day === end.slice(0, 10) ? day : '';
  }
  function groupByDay(items, getDay) {
    const groups = new Map();
    for (const item of items) {
      const day = getDay(item);
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(item);
    }
    return [...groups].sort(([a], [b]) => a === b ? 0 : !a ? 1 : !b ? -1 : a.localeCompare(b));
  }
  function dayLabel(day) {
    if (!day) return 'Dates multiples ou à vérifier';
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  }
  const api = { validDate, parsePeriods, periodDay, formatPeriods, boundsDay, groupByDay, dayLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.agendaPeriods = api;
})(globalThis);
