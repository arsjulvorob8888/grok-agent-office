// Расписание внешнего мозга. Часы — по Москве, без летнего времени (UTC+3).

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const DEFAULT_HOURS = [9, 11, 13, 15, 17, 19, 21, 23];

function parseBrainSchedule(raw) {
  const source = raw === undefined || raw === null || String(raw).trim() === ''
    ? DEFAULT_HOURS.join(',')
    : String(raw);
  const hours = source.split(/[^0-9]+/)
    .map((part) => Number(part))
    .filter((hour) => Number.isInteger(hour) && hour >= 0 && hour <= 23);
  const unique = [...new Set(hours)].sort((left, right) => left - right);
  return unique.length ? unique : DEFAULT_HOURS.slice();
}

function brainHours(env = process.env) {
  return parseBrainSchedule(env.BRAIN_SCHEDULE);
}

function mskWall(date) {
  const shifted = new Date(date.getTime() + MSK_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth(),
    d: shifted.getUTCDate(),
    h: shifted.getUTCHours(),
    min: shifted.getUTCMinutes(),
    s: shifted.getUTCSeconds(),
    ms: shifted.getUTCMilliseconds(),
  };
}

function fromMsk(year, month, day, hour) {
  return new Date(Date.UTC(year, month, day, hour - 3, 0, 0, 0));
}

function nextRunAt(now = new Date(), hours = DEFAULT_HOURS) {
  const wall = mskWall(now);
  const started = wall.min > 0 || wall.s > 0 || wall.ms > 0;
  for (let day = 0; day < 3; day += 1) {
    for (const hour of hours) {
      if (day === 0 && (hour < wall.h || (hour === wall.h && started))) continue;
      return fromMsk(wall.y, wall.m, wall.d + day, hour);
    }
  }
  return fromMsk(wall.y, wall.m, wall.d + 1, hours[0]);
}

function formatMskClock(value) {
  const wall = mskWall(value instanceof Date ? value : new Date(value));
  return `${String(wall.h).padStart(2, '0')}:${String(wall.min).padStart(2, '0')}`;
}

function formatMskHour(value) {
  const wall = mskWall(value instanceof Date ? value : new Date(value));
  return `${String(wall.h).padStart(2, '0')}:00`;
}

function acceptanceMessage(requestedAt, nextAt) {
  return `Заявка на цикл принята в ${formatMskClock(requestedAt)} МСК. Цикл считает внешний мозг (Путин), ближайший запуск — ${formatMskHour(nextAt)} МСК. Идеи появятся в очереди решений.`;
}

function alreadyMessage(requestedAt) {
  return `Заявка уже принята в ${formatMskClock(requestedAt)} МСК.`;
}

function thinkingMessage(requestedAt) {
  return `Цикл запущен в ${formatMskClock(requestedAt)} МСК. Внешний мозг (Путин) уже думает — идеи появятся в очереди решений примерно через 5–15 минут.`;
}

module.exports = {
  DEFAULT_HOURS,
  parseBrainSchedule,
  brainHours,
  nextRunAt,
  formatMskClock,
  formatMskHour,
  acceptanceMessage,
  alreadyMessage,
  thinkingMessage,
};
