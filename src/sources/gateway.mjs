import { fetchEastmoneyHistory } from './eastmoney.mjs';
import { fetchNasdaqHistory } from './nasdaq.mjs';
import { fetchTencentHistory } from './tencent.mjs';

export class AllSourcesFetchError extends Error {
  constructor(nasdaqError, tencentError, eastmoneyError) {
    const fallbackError = `腾讯财经: ${tencentError}；东方财富: ${eastmoneyError}`;
    super(
      `全部数据源均获取失败 | Nasdaq: ${nasdaqError} | ${fallbackError}`,
    );
    this.name = 'AllSourcesFetchError';
    this.nasdaqError = nasdaqError;
    this.tencentError = tencentError;
    this.eastmoneyError = eastmoneyError;
    this.fallbackError = fallbackError;
  }
}

export { AllSourcesFetchError as DualSourceFetchError };

async function tryDomesticFallbackChain({
  config,
  fetchTencentFn,
  fetchEastmoneyFn,
  fetchFn,
  logger,
}) {
  let tencentError = '';
  try {
    return await fetchTencentFn({ config, fetchFn, logger });
  } catch (err) {
    tencentError = err?.message || String(err);
    logger.warn?.(`[gateway] 腾讯财经备用源失败，切换东方财富: ${tencentError}`);
  }

  try {
    const em = await fetchEastmoneyFn({ config, fetchFn, logger });
    return {
      ...em,
      tencentError,
    };
  } catch (err) {
    const eastmoneyError = err?.message || String(err);
    const wrapped = new Error(`腾讯财经: ${tencentError}；东方财富: ${eastmoneyError}`);
    wrapped.tencentError = tencentError;
    wrapped.eastmoneyError = eastmoneyError;
    throw wrapped;
  }
}

/**
 * Fetch NDX history always starting from Nasdaq official source (3 retries),
 * falling back to domestic sources (Tencent Finance -> Eastmoney) if blocked or lagging.
 */
export async function fetchMarketHistory({
  todayBjt,
  latestExpectedUsDate = null,
  config = {},
  fetchNasdaqFn = fetchNasdaqHistory,
  fetchTencentFn = fetchTencentHistory,
  fetchEastmoneyFn = fetchEastmoneyHistory,
  fetchFn,
  sleepFn,
  logger = console,
} = {}) {
  try {
    const primary = await fetchNasdaqFn({
      todayBjt,
      config,
      fetchFn,
      sleepFn,
      logger,
    });

    const primaryLatestDate = primary.bars.at(-1)?.date || '';
    if (latestExpectedUsDate && primaryLatestDate < latestExpectedUsDate) {
      logger.warn?.(
        `[gateway] Nasdaq 最新收盘日期 (${primaryLatestDate}) 早于预期美股交易日 (${latestExpectedUsDate})，探测国内备用源交叉确认`,
      );
      try {
        const probe = await tryDomesticFallbackChain({
          config,
          fetchTencentFn,
          fetchEastmoneyFn,
          fetchFn,
          logger,
        });
        const probeLatestDate = probe.bars.at(-1)?.date || '';
        if (probeLatestDate > primaryLatestDate) {
          const shortName = probe.source === 'tencent' ? '腾讯财经' : '东方财富';
          return {
            ...probe,
            sourceLabel: `${shortName}（国内备用：Nasdaq 历史表暂未更新）`,
            fallbackReason: `Nasdaq 最新仅到 ${primaryLatestDate}，滞后于 ${probeLatestDate}`,
          };
        }
      } catch (probeErr) {
        logger.warn?.(
          `[gateway] 国内备用源交叉探测失败，保留 Nasdaq 返回序列: ${probeErr.message}`,
        );
      }
    }

    return primary;
  } catch (nasdaqErr) {
    const nasdaqMsg = nasdaqErr?.message || String(nasdaqErr);
    logger.warn?.(`[gateway] 主源失败，自动降级至国内备用源: ${nasdaqMsg}`);

    try {
      const fallback = await tryDomesticFallbackChain({
        config,
        fetchTencentFn,
        fetchEastmoneyFn,
        fetchFn,
        logger,
      });
      return {
        ...fallback,
        fallbackReason: nasdaqMsg,
      };
    } catch (fallbackErr) {
      throw new AllSourcesFetchError(
        nasdaqMsg,
        fallbackErr.tencentError || fallbackErr.message,
        fallbackErr.eastmoneyError || fallbackErr.message,
      );
    }
  }
}
