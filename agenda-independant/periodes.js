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
      const { ranges, unknown } = parsePeriods(period);
      if (unknown) return `${period} (à vérifier)`;
      const [from, to] = ranges[0];
      const start = from.split('-').reverse().join('/');
      const end = to.split('-').reverse().join('/');
      return start === end ? start : `${start} au ${end}`;
    }).join(' ; ');
  }
  function boundsDay(start, end) {
    if (!/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(start) || !/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(end)) return '';
    const day = start.slice(0, 10);
    if (!validDate(day) || day !== end.slice(0, 10)) return '';
    if (start.slice(11, 13) === '24' || end.slice(11, 13) === '24') return '';
    const startTime = Date.parse(start);
    const endTime = Date.parse(end);
    if (Number.isNaN(startTime) || Number.isNaN(endTime)) return '';
    if (start.length > 10 && end.length > 10 && startTime > endTime) return '';
    return day;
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
  function groupEventsByPeriod(items, start, end, filtering) {
    const entries = [];
    for (const item of items) {
      const { ranges, unknown } = parsePeriods(item.periodes);
      const days = new Set();
      let uncertain = !filtering && unknown;
      for (const [from, to] of ranges) {
        if ((start && to < start) || (end && from > end)) continue;
        if (from === to) days.add(from);
        else uncertain = true;
      }
      for (const day of days) entries.push({ day, item });
      if (uncertain) entries.push({ day: '', item });
    }
    return groupByDay(entries, entry => entry.day);
  }
  function dayLabel(day) {
    if (!day) return 'Dates multiples ou à vérifier';
    return formatDate(new Date(`${day}T00:00:00Z`), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  function formatDate(date, options) {
    return new Intl.DateTimeFormat('fr-FR', options).formatToParts(date).map(part =>
      part.type === 'weekday' || part.type === 'month'
        ? part.value.replace(/^\p{L}/u, letter => letter.toLocaleUpperCase('fr-FR'))
        : part.value
    ).join('');
  }
  const api = { validDate, parsePeriods, periodDay, formatPeriods, boundsDay, groupByDay, groupEventsByPeriod, dayLabel, formatDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.agendaPeriods = api;
})(globalThis);
