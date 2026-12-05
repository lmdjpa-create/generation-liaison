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
  const api = { validDate, parsePeriods };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.agendaPeriods = api;
})(globalThis);
