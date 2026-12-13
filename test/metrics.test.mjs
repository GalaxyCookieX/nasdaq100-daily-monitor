import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDrawdownMetrics } from '../src/metrics.mjs';

test('computeDrawdownMetrics calculates 18-month closing high and drawdown accurately', () => {
  const bars = [
    // Outside 18-month window relative to 2026-08-31 (window starts 2025-02-28)
    { date: '2025-02-27', close: 30000 },
    // Inside 18-month window
    { date: '2025-02-28', close: 21000 },
    { date: '2026-02-19', close: 25000 },
    { date: '2026-08-28', close: 23000 },
    { date: '2026-08-31', close: 22500 },
  ];

  const metrics = computeDrawdownMetrics(bars, 18);
  assert.equal(metrics.windowStartDate, '2025-02-28');
  assert.equal(metrics.windowTradingDays, 4);
  assert.equal(metrics.peakDate, '2026-02-19');
  assert.equal(metrics.peakClose, 25000);
  assert.equal(metrics.latestDate, '2026-08-31');
  assert.equal(metrics.latestClose, 22500);
  assert.equal(metrics.dailyChange, -500);
  assert.ok(Math.abs(metrics.dailyChangePct - (-500 / 23000) * 100) < 1e-9);
  assert.equal(metrics.isNewHigh, false);
  assert.equal(metrics.drawdownPoints, -2500);
  assert.equal(metrics.drawdownPct, -10);
});

test('computeDrawdownMetrics returns 0 drawdown on new 18-month closing high', () => {
  const bars = [
    { date: '2025-07-01', close: 22000 },
    { date: '2026-12-10', close: 25800 },
    { date: '2026-12-11', close: 26000 },
  ];

  const metrics = computeDrawdownMetrics(bars, 18);
  assert.equal(metrics.isNewHigh, true);
  assert.equal(metrics.peakDate, '2026-12-11');
  assert.equal(metrics.peakClose, 26000);
  assert.equal(metrics.drawdownPoints, 0);
  assert.equal(metrics.drawdownPct, 0);
});
