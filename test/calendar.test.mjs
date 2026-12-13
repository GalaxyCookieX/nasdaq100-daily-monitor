import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTargetUsWindow,
  getUsMarketHolidays,
  isDomesticTradingDay,
  isUsTradingDay,
  resolveCnHolidaySet,
  subtractCalendarMonths,
} from '../src/calendar.mjs';

test('subtractCalendarMonths handles leap years and month-end clamping', () => {
  assert.equal(subtractCalendarMonths('2026-08-31', 18), '2025-02-28');
  assert.equal(subtractCalendarMonths('2025-08-31', 18), '2024-02-29');
  assert.equal(subtractCalendarMonths('2026-12-11', 18), '2025-06-11');
});

test('domestic trading day excludes weekends, statutory holidays, and weekend make-up workdays', async () => {
  const holidays = await resolveCnHolidaySet([2026, 2027], {});
  // 2026-01-01 ~ 01-03 New Year holiday, 2026-01-04 Sunday make-up workday -> A-share closed
  assert.equal(isDomesticTradingDay('2026-01-01', holidays), false);
  assert.equal(isDomesticTradingDay('2026-01-04', holidays), false);
  assert.equal(isDomesticTradingDay('2026-01-05', holidays), true);

  // 2026-10-10 Saturday make-up workday -> A-share closed
  assert.equal(isDomesticTradingDay('2026-10-10', holidays), false);

  // 2027-02-14 Sunday make-up workday -> A-share closed
  assert.equal(isDomesticTradingDay('2027-02-14', holidays), false);
  assert.equal(isDomesticTradingDay('2027-02-15', holidays), true);
});

test('US market holidays match NYSE rules including Good Friday and observed holidays', () => {
  const h2026 = getUsMarketHolidays(2026);
  assert.equal(h2026.get('2026-01-01'), "New Year's Day");
  assert.equal(h2026.get('2026-01-19'), 'Martin Luther King, Jr. Day');
  assert.equal(h2026.get('2026-02-16'), "Presidents' Day");
  assert.equal(h2026.get('2026-04-03'), 'Good Friday');
  assert.equal(h2026.get('2026-05-25'), 'Memorial Day');
  assert.equal(h2026.get('2026-06-19'), 'Juneteenth National Independence Day');
  assert.equal(h2026.get('2026-07-03'), 'Independence Day');
  assert.equal(h2026.get('2026-09-07'), 'Labor Day');
  assert.equal(h2026.get('2026-11-26'), 'Thanksgiving Day');
  assert.equal(h2026.get('2026-12-25'), 'Christmas Day');
  assert.equal(h2026.size, 10);

  const h2027 = getUsMarketHolidays(2027);
  assert.equal(h2027.get('2027-03-26'), 'Good Friday');
  assert.equal(h2027.get('2027-06-18'), 'Juneteenth National Independence Day');
  assert.equal(h22027(h2027, '2027-07-05'), 'Independence Day');
  assert.equal(h2027.get('2027-12-24'), 'Christmas Day');
  // 2028-01-01 is Saturday: NYSE does NOT observe on Friday 2027-12-31
  assert.equal(isUsTradingDay('2027-12-31'), true);
});

function h22027(map, key) {
  return map.get(key);
}

test('computeTargetUsWindow aligns Monday morning, US holidays, Good Friday, and post-CN-holiday resumption', async () => {
  const holidays = await resolveCnHolidaySet([2026], {});

  // Regular Tuesday (2026-12-08): checks Monday US session (2026-12-07)
  const tue = computeTargetUsWindow('2026-12-08', holidays);
  assert.deepEqual(tue.expectedUsTradeDates, ['2026-12-07']);
  assert.equal(tue.latestExpectedUsDate, '2026-12-07');

  // Regular Monday (2026-12-14): checks Friday US session (2026-12-11)
  const mon = computeTargetUsWindow('2026-12-14', holidays);
  assert.deepEqual(mon.expectedUsTradeDates, ['2026-12-11']);
  assert.equal(mon.latestExpectedUsDate, '2026-12-11');

  // Tuesday after US MLK Monday holiday (2026-01-20 BJT): overnight 2026-01-19 US closed -> skip
  const afterMlk = computeTargetUsWindow('2026-01-20', holidays);
  assert.deepEqual(afterMlk.expectedUsTradeDates, []);
  assert.equal(afterMlk.usHolidaysInWindow.length, 1);

  // Friday after Thanksgiving (2026-11-27 BJT): overnight 2026-11-26 US closed -> skip
  const afterThanksgiving = computeTargetUsWindow('2026-11-27', holidays);
  assert.deepEqual(afterThanksgiving.expectedUsTradeDates, []);

  // First CN trading day after 2026 National Day (2026-10-08 BJT, prev CN was 2026-09-30)
  // Window is (2026-09-29, 2026-10-07], covering 09-30 .. 10-07 -> latest is 2026-10-07
  const afterNationalDay = computeTargetUsWindow('2026-10-08', holidays);
  assert.equal(afterNationalDay.prevDomesticTradeDate, '2026-09-30');
  assert.equal(afterNationalDay.latestExpectedUsDate, '2026-10-07');
  assert.ok(afterNationalDay.expectedUsTradeDates.includes('2026-10-02'));
});
