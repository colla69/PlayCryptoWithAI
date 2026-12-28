/**
 * Exchange wall-clock time <-> UTC. US sessions are defined in New York time, which is
 * UTC-4 in summer and UTC-5 in winter, so a fixed offset is wrong for half the year.
 */

const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return formatters.get(timeZone);
}

function wallParts(ms, timeZone) {
  const parts = {};
  for (const { type, value } of formatter(timeZone).formatToParts(new Date(ms))) parts[type] = Number(value);
  return parts;
}

/** Wall time minus UTC at the given instant, in ms. */
function offsetMs(ms, timeZone) {
  const p = wallParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * @param {string} date  'YYYY-MM-DD' in the zone
 * @param {string} clock 'HH:MM' or 'HHMM' in the zone
 * @returns {number} UTC ms
 */
export function zonedTimeToUtc(date, clock, timeZone = 'America/New_York') {
  const [year, month, day] = date.split('-').map(Number);
  const digits = clock.replace(':', '');
  const wall = Date.UTC(year, month - 1, day, Number(digits.slice(0, 2)), Number(digits.slice(2, 4)));
  // Two passes: the offset at the first guess can differ from the offset at the answer
  // on the two days a year the clocks change.
  let utc = wall - offsetMs(wall, timeZone);
  utc = wall - offsetMs(utc, timeZone);
  return utc;
}

const pad = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' of an instant in the zone. */
export function zonedDate(ms, timeZone = 'America/New_York') {
  const p = wallParts(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** 'HH:MM' of an instant in the zone. */
export function zonedClock(ms, timeZone = 'America/New_York') {
  const p = wallParts(ms, timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** 'YYYY-MM-DD' shifted by whole calendar days. */
export function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
