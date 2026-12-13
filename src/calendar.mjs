import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafe, writeJsonAtomic } from './config.mjs';
import { httpFetch } from './http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_CN_HOLIDAYS_PATH = path.join(__dirname, 'data', 'cn-holidays.json');

const bjtPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const usDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function formatParts(formatter, date) {
  const parts = formatter.formatToParts(date);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }
  return map;
}

/**
 * Get current Beijing Time (Asia/Shanghai) date/time parts independent of host TZ.
 */
export function getBjtDateParts(date = new Date()) {
  const m = formatParts(bjtPartsFormatter, date);
  const hour = Number.parseInt(m.hour, 10) % 24;
  const minute = Number.parseInt(m.minute, 10);
  const second = Number.parseInt(m.second, 10);
  const dateStr = `${m.year}-${m.month}-${m.day}`;
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  return {
    year: Number.parseInt(m.year, 10),
    month: Number.parseInt(m.month, 10),
    day: Number.parseInt(m.day, 10),
    hour,
    minute,
    second,
    dateStr,
    timestampStr: `${dateStr} ${hh}:${mm}:${ss} BJT`,
  };
}

/**
 * Convert Unix seconds to YYYY-MM-DD in America/New_York timezone.
 */
export function unixSecondsToUsEasternDate(unixSeconds) {
  const m = formatParts(usDateFormatter, new Date(unixSeconds * 1000));
  return `${m.year}-${m.month}-${m.day}`;
}

export function parseDateStr(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr));
  if (!match) {
    throw new Error(`无效日期格式: ${dateStr}（预期 YYYY-MM-DD）`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() + 1 !== month ||
    utc.getUTCDate() !== day
  ) {
    throw new Error(`不存在的日期: ${dateStr}`);
  }
  return { year, month, day };
}

export function formatUtcDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDays(dateStr, deltaDays) {
  const { year, month, day } = parseDateStr(dateStr);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatUtcDate(
    utc.getUTCFullYear(),
    utc.getUTCMonth() + 1,
    utc.getUTCDate(),
  );
}

/**
 * ISO weekday: Monday = 1 ... Sunday = 7.
 */
export function getIsoWeekday(dateStr) {
  const { year, month, day } = parseDateStr(dateStr);
  const dayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dayIndex === 0 ? 7 : dayIndex;
}

function getDaysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Subtract calendar months cleanly (clamping end-of-month dates such as Aug 31 - 18m -> Feb 28/29).
 */
export function subtractCalendarMonths(dateStr, months) {
  const { year, month, day } = parseDateStr(dateStr);
  const totalMonths = year * 12 + (month - 1) - months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = getDaysInMonth(targetYear, targetMonth);
  const targetDay = Math.min(day, maxDay);
  return formatUtcDate(targetYear, targetMonth, targetDay);
}

function loadBuiltinCnHolidays() {
  const raw = fs.readFileSync(BUILTIN_CN_HOLIDAYS_PATH, 'utf8');
  return JSON.parse(raw);
}

const HOLIDAY_CN_MIRRORS = [
  (year) =>
    `https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
  (year) =>
    `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
  (year) =>
    `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
];

async function fetchYearHolidaysFromMirror(year, config, fetchFn) {
  for (const buildUrl of HOLIDAY_CN_MIRRORS) {
    const url = buildUrl(year);
    try {
      const res = await httpFetch(url, {
        timeoutMs: 5000,
        proxyUrl: config.marketProxyUrl,
        noProxyList: config.noProxyList,
        fetchImpl: fetchFn,
      });
      if (!res.ok) {
        continue;
      }
      const data = await res.json();
      if (!data || !Array.isArray(data.days)) {
        continue;
      }
      const offDays = data.days
        .filter((d) => d && d.isOffDay === true && typeof d.date === 'string')
        .map((d) => d.date);
      return offDays;
    } catch {
      // Try next mirror silently
    }
  }
  return null;
}

/**
 * Resolve China A-share statutory non-trading days across requested years.
 * Combines built-in 2025-2027 JSON, local cache, auto-fetch for 2028+, and CN_EXTRA_HOLIDAYS.
 */
export async function resolveCnHolidaySet(
  years,
  config = {},
  { fetchFn, logger = console } = {},
) {
  const builtin = loadBuiltinCnHolidays();
  const cacheFile = config.holidayCacheFile;
  const cached = cacheFile ? readJsonSafe(cacheFile, {}) : {};
  const holidaySet = new Set();

  let cacheUpdated = false;
  const uniqueYears = Array.from(new Set(years.map((y) => String(y))));

  for (const yearStr of uniqueYears) {
    if (Array.isArray(builtin[yearStr])) {
      for (const d of builtin[yearStr]) {
        holidaySet.add(d);
      }
      continue;
    }

    if (Array.isArray(cached[yearStr])) {
      for (const d of cached[yearStr]) {
        holidaySet.add(d);
      }
      continue;
    }

    const fetched = await fetchYearHolidaysFromMirror(yearStr, config, fetchFn);
    if (fetched) {
      cached[yearStr] = fetched;
      cacheUpdated = true;
      for (const d of fetched) {
        holidaySet.add(d);
      }
    } else {
      logger.warn?.(
        `[calendar] 未内置 ${yearStr} 年中国法定节假日且远程获取失败，将仅按周末与 CN_EXTRA_HOLIDAYS 判定`,
      );
    }
  }

  if (cacheUpdated && cacheFile) {
    try {
      writeJsonAtomic(cacheFile, cached);
    } catch (err) {
      logger.warn?.(`[calendar] 写入节假日缓存失败: ${err.message}`);
    }
  }

  if (Array.isArray(config.cnExtraHolidays)) {
    for (const d of config.cnExtraHolidays) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        holidaySet.add(d);
      }
    }
  }

  return holidaySet;
}

/**
 * Domestic China A-share & QDII fund operation trading day: Mon-Fri excluding statutory holidays.
 * Weekend make-up workdays remain closed for A-share trading.
 */
export function isDomesticTradingDay(dateStr, cnHolidaySet) {
  const weekday = getIsoWeekday(dateStr);
  if (weekday >= 6) {
    return false;
  }
  return !cnHolidaySet.has(dateStr);
}

/**
 * Find the previous domestic trading day strictly before todayBjt.
 */
export function getPrevDomesticTradingDay(todayBjt, cnHolidaySet, maxLookbackDays = 30) {
  for (let offset = 1; offset <= maxLookbackDays; offset += 1) {
    const candidate = addDays(todayBjt, -offset);
    if (isDomesticTradingDay(candidate, cnHolidaySet)) {
      return candidate;
    }
  }
  throw new Error(`在 ${todayBjt} 前 ${maxLookbackDays} 天内未找到上一个国内交易日`);
}

function getNthWeekdayOfMonth(year, month, isoWeekday, nth) {
  const firstDay = formatUtcDate(year, month, 1);
  const firstWd = getIsoWeekday(firstDay);
  const offset = (isoWeekday - firstWd + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return formatUtcDate(year, month, day);
}

function getLastWeekdayOfMonth(year, month, isoWeekday) {
  const lastDayNum = getDaysInMonth(year, month);
  const lastDay = formatUtcDate(year, month, lastDayNum);
  const lastWd = getIsoWeekday(lastDay);
  const backOffset = (lastWd - isoWeekday + 7) % 7;
  return formatUtcDate(year, month, lastDayNum - backOffset);
}

/**
 * Meeus/Jones/Butcher Gregorian Easter Sunday calculation.
 */
function getEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return formatUtcDate(year, month, day);
}

function getObservedFixedHoliday(year, month, day, allowFridayOnSaturday = true) {
  const actual = formatUtcDate(year, month, day);
  const wd = getIsoWeekday(actual);
  if (wd === 6) {
    return allowFridayOnSaturday ? addDays(actual, -1) : null;
  }
  if (wd === 7) {
    return addDays(actual, 1);
  }
  return actual;
}

const usHolidayCache = new Map();

/**
 * Compute NYSE / NASDAQ statutory full-day market holidays for a given year.
 */
export function getUsMarketHolidays(year) {
  if (usHolidayCache.has(year)) {
    return usHolidayCache.get(year);
  }

  const holidays = new Map();

  // New Year's Day: NYSE does not close on Dec 31 Friday when Jan 1 falls on Saturday.
  const newYears = getObservedFixedHoliday(year, 1, 1, false);
  if (newYears) {
    holidays.set(newYears, "New Year's Day");
  }

  holidays.set(
    getNthWeekdayOfMonth(year, 1, 1, 3),
    'Martin Luther King, Jr. Day',
  );
  holidays.set(getNthWeekdayOfMonth(year, 2, 1, 3), "Presidents' Day");

  const goodFriday = addDays(getEasterSunday(year), -2);
  holidays.set(goodFriday, 'Good Friday');

  holidays.set(getLastWeekdayOfMonth(year, 5, 1), 'Memorial Day');

  if (year >= 2022) {
    const juneteenth = getObservedFixedHoliday(year, 6, 19, true);
    if (juneteenth) {
      holidays.set(juneteenth, 'Juneteenth National Independence Day');
    }
  }

  const independenceDay = getObservedFixedHoliday(year, 7, 4, true);
  if (independenceDay) {
    holidays.set(independenceDay, 'Independence Day');
  }

  holidays.set(getNthWeekdayOfMonth(year, 9, 1, 1), 'Labor Day');
  holidays.set(getNthWeekdayOfMonth(year, 11, 4, 4), 'Thanksgiving Day');

  const christmas = getObservedFixedHoliday(year, 12, 25, true);
  if (christmas) {
    holidays.set(christmas, 'Christmas Day');
  }

  usHolidayCache.set(year, holidays);
  return holidays;
}

export function getUsHolidayName(dateStr) {
  const { year } = parseDateStr(dateStr);
  return getUsMarketHolidays(year).get(dateStr) || null;
}

export function isUsTradingDay(dateStr) {
  const weekday = getIsoWeekday(dateStr);
  if (weekday >= 6) {
    return false;
  }
  return getUsHolidayName(dateStr) === null;
}

/**
 * Compute expected US trading sessions covered at todayBjt 08:20:
 * Window is (prevDomesticTradeDate - 1, todayBjt - 1].
 */
export function computeTargetUsWindow(todayBjt, cnHolidaySet) {
  const prevDomesticTradeDate = getPrevDomesticTradingDay(todayBjt, cnHolidaySet);
  const windowStartExclusive = addDays(prevDomesticTradeDate, -1);
  const windowEndInclusive = addDays(todayBjt, -1);

  const expectedUsTradeDates = [];
  const usHolidaysInWindow = [];

  let cursor = addDays(windowStartExclusive, 1);
  while (cursor <= windowEndInclusive) {
    const wd = getIsoWeekday(cursor);
    if (wd <= 5) {
      const holidayName = getUsHolidayName(cursor);
      if (holidayName) {
        usHolidaysInWindow.push({ date: cursor, name: holidayName });
      } else {
        expectedUsTradeDates.push(cursor);
      }
    }
    cursor = addDays(cursor, 1);
  }

  return {
    prevDomesticTradeDate,
    windowStartExclusive,
    windowEndInclusive,
    expectedUsTradeDates,
    latestExpectedUsDate: expectedUsTradeDates.at(-1) || null,
    usHolidaysInWindow,
  };
}
