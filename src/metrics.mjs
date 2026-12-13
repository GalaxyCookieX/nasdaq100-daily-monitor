import { subtractCalendarMonths } from './calendar.mjs';

/**
 * Compute latest close, 1-day change, and drawdown from the N-month closing high.
 */
export function computeDrawdownMetrics(bars, lookbackMonths = 18) {
  if (!Array.isArray(bars) || bars.length < 2) {
    throw new Error('计算回撤至少需要 2 个交易日的有效收盘数据');
  }

  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1);
  const prev = sorted.at(-2);

  const windowStartDate = subtractCalendarMonths(latest.date, lookbackMonths);
  const windowBars = sorted.filter(
    (bar) => bar.date >= windowStartDate && bar.date <= latest.date,
  );

  if (windowBars.length === 0) {
    throw new Error(`回撤统计窗口 ${windowStartDate} ~ ${latest.date} 内无有效收盘数据`);
  }

  let peakBar = windowBars[0];
  for (const bar of windowBars) {
    // Prefer the most recent date when two closes match identically.
    if (bar.close >= peakBar.close) {
      peakBar = bar;
    }
  }

  const dailyChange = latest.close - prev.close;
  const dailyChangePct = (dailyChange / prev.close) * 100;

  const isNewHigh = latest.close >= peakBar.close;
  const drawdownPoints = isNewHigh ? 0 : latest.close - peakBar.close;
  const drawdownPct = isNewHigh
    ? 0
    : ((latest.close - peakBar.close) / peakBar.close) * 100;

  return {
    lookbackMonths,
    latestDate: latest.date,
    latestClose: latest.close,
    prevDate: prev.date,
    prevClose: prev.close,
    dailyChange,
    dailyChangePct,
    windowStartDate,
    windowTradingDays: windowBars.length,
    peakDate: peakBar.date,
    peakClose: peakBar.close,
    isNewHigh,
    drawdownPoints,
    drawdownPct,
  };
}
