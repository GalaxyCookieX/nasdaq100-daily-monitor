import {
  computeTargetUsWindow,
  getBjtDateParts,
  isDomesticTradingDay,
  parseDateStr,
  resolveCnHolidaySet,
} from './calendar.mjs';
import { getConfig, readJsonSafe, writeJsonAtomic } from './config.mjs';
import {
  buildFailureAlertCard,
  buildMarketCard,
  sendFeishuCard,
} from './feishu.mjs';
import { computeDrawdownMetrics } from './metrics.mjs';
import { AllSourcesFetchError, fetchMarketHistory } from './sources/gateway.mjs';

/**
 * Execute one daily check cycle (used by both --run-once/crontab and --daemon).
 */
export async function runDailyCheck({
  dryRun = false,
  force = false,
  dateOverride = '',
  config = getConfig(),
  deps = {},
} = {}) {
  const logger = deps.logger || console;
  const nowDate = deps.now ? new Date(deps.now) : new Date();
  const bjtNow = getBjtDateParts(nowDate);
  const todayBjt = dateOverride || bjtNow.dateStr;

  const { year } = parseDateStr(todayBjt);
  const resolveHolidays = deps.resolveCnHolidaySet || resolveCnHolidaySet;
  const cnHolidaySet = await resolveHolidays([year - 1, year, year + 1], config, {
    fetchFn: deps.fetchFn,
    logger,
  });

  if (!force && !isDomesticTradingDay(todayBjt, cnHolidaySet)) {
    logger.info?.(`[runner] ${todayBjt} 非国内 A 股交易日，静默跳过`);
    return {
      status: 'skipped',
      reason: 'not_domestic_trading_day',
      todayBjt,
    };
  }

  const windowInfo = computeTargetUsWindow(todayBjt, cnHolidaySet);
  if (!force && windowInfo.expectedUsTradeDates.length === 0) {
    const holidayText = windowInfo.usHolidaysInWindow
      .map((h) => `${h.date}(${h.name})`)
      .join(', ');
    logger.info?.(
      `[runner] ${todayBjt} 覆盖窗口 (${windowInfo.windowStartExclusive}, ${windowInfo.windowEndInclusive}] 美股休市${holidayText ? ` [${holidayText}]` : ''}，静默跳过`,
    );
    return {
      status: 'skipped',
      reason: 'us_market_closed',
      todayBjt,
      windowInfo,
    };
  }

  const state = readJsonSafe(config.stateFile, {});
  if (
    !force &&
    windowInfo.latestExpectedUsDate &&
    state.lastPushedUsTradeDate === windowInfo.latestExpectedUsDate
  ) {
    logger.info?.(
      `[runner] 美股交易日 ${state.lastPushedUsTradeDate} 已推送过，跳过重复执行`,
    );
    return {
      status: 'skipped',
      reason: 'already_pushed',
      todayBjt,
      lastPushedUsTradeDate: state.lastPushedUsTradeDate,
    };
  }

  const fetchMarket = deps.fetchMarketHistory || fetchMarketHistory;
  const sendCard = deps.sendFeishuCard || sendFeishuCard;

  let history;
  try {
    history = await fetchMarket({
      todayBjt,
      latestExpectedUsDate: force ? null : windowInfo.latestExpectedUsDate,
      config,
      fetchNasdaqFn: deps.fetchNasdaqFn,
      fetchTencentFn: deps.fetchTencentFn,
      fetchEastmoneyFn: deps.fetchEastmoneyFn,
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger,
    });
  } catch (err) {
    if (err instanceof AllSourcesFetchError) {
      logger.error?.(`[runner] ${err.message}`);
      if (!dryRun && config.alertOnFailure && config.feishuWebhookUrl) {
        const alertCard = buildFailureAlertCard({
          todayBjt,
          expectedUsDate: windowInfo.latestExpectedUsDate,
          nasdaqError: err.nasdaqError,
          fallbackError: err.fallbackError,
          occurredAtBjt: bjtNow.timestampStr,
        });
        try {
          await sendCard({ card: alertCard, config, fetchFn: deps.fetchFn });
          logger.info?.('[runner] 已推送飞书双源异常告警卡片');
        } catch (alertErr) {
          logger.error?.(`[runner] 异常告警卡片推送失败: ${alertErr.message}`);
        }
      }
    }
    throw err;
  }

  const barsCutoff =
    force && !dateOverride ? history.bars.at(-1).date : windowInfo.windowEndInclusive;
  const effectiveBars = history.bars.filter((bar) => bar.date <= barsCutoff);

  if (effectiveBars.length < 2) {
    logger.info?.(
      `[runner] 截止 ${barsCutoff} 有效收盘记录不足，静默跳过`,
    );
    return {
      status: 'skipped',
      reason: 'no_new_us_session_in_window',
      todayBjt,
      windowInfo,
    };
  }

  const latestBar = effectiveBars.at(-1);
  if (!force) {
    const inWindow =
      latestBar.date > windowInfo.windowStartExclusive &&
      latestBar.date <= windowInfo.windowEndInclusive;
    const isUnpushed = latestBar.date !== state.lastPushedUsTradeDate;

    if (!inWindow || !isUnpushed) {
      logger.info?.(
        `[runner] 行情最新日期为 ${latestBar.date}（窗口 (${windowInfo.windowStartExclusive}, ${windowInfo.windowEndInclusive}]，已推=${state.lastPushedUsTradeDate || '无'}），确认为美股休市或已推送，静默跳过`,
      );
      return {
        status: 'skipped',
        reason: !isUnpushed ? 'already_pushed' : 'no_new_us_session_in_window',
        todayBjt,
        latestAvailableDate: latestBar.date,
        windowInfo,
      };
    }
  }

  const metrics = computeDrawdownMetrics(effectiveBars, config.lookbackMonths);
  const pushedAtBjt = getBjtDateParts(new Date()).timestampStr;
  const sourceMeta = {
    source: history.source,
    sourceLabel: history.sourceLabel,
    attempts: history.attempts,
    fallbackReason: history.fallbackReason || '',
  };

  const card = buildMarketCard({
    metrics,
    sourceMeta,
    pushedAtBjt,
    colorScheme: config.colorScheme,
  });

  if (dryRun) {
    logger.info?.(
      `[runner][dry-run] 交易日=${metrics.latestDate}, 收盘=${metrics.latestClose}, 18月峰值=${metrics.peakClose}(${metrics.peakDate}), 回撤=${metrics.drawdownPct.toFixed(2)}%, 数据源=${sourceMeta.sourceLabel}`,
    );
    return {
      status: 'dry_run',
      todayBjt,
      metrics,
      sourceMeta,
      card,
    };
  }

  await sendCard({ card, config, fetchFn: deps.fetchFn });

  writeJsonAtomic(config.stateFile, {
    lastPushedUsTradeDate: metrics.latestDate,
    lastPushedBjtDate: todayBjt,
    lastSource: sourceMeta.source,
    lastClose: metrics.latestClose,
    lastDrawdownPct: Number(metrics.drawdownPct.toFixed(4)),
    updatedAt: pushedAtBjt,
  });

  logger.info?.(
    `[runner] 推送成功: 美东 ${metrics.latestDate} 收盘 ${metrics.latestClose}, 回撤 ${metrics.drawdownPct.toFixed(2)}%, 数据源 ${sourceMeta.sourceLabel}`,
  );

  return {
    status: 'pushed',
    todayBjt,
    metrics,
    sourceMeta,
    card,
  };
}
