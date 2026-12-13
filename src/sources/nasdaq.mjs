import { subtractCalendarMonths } from '../calendar.mjs';
import { httpFetch, sleep } from '../http.mjs';

export const NASDAQ_BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
  Origin: 'https://www.nasdaq.com',
  Referer: 'https://www.nasdaq.com/market-activity/index/ndx/historical',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Sec-Ch-Ua': '"Chromium";v="131", "Not_A Brand";v="24", "Google Chrome";v="131"',
  'Sec-Ch-Ua-Mobile': '?0',
  'Sec-Ch-Ua-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-site',
  Connection: 'keep-alive',
};

/**
 * Parse Nasdaq MM/DD/YYYY (or YYYY-MM-DD) date into YYYY-MM-DD.
 */
export function parseNasdaqDate(rawDate) {
  const s = String(rawDate || '').trim();
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (usMatch) {
    const mm = usMatch[1].padStart(2, '0');
    const dd = usMatch[2].padStart(2, '0');
    const yyyy = usMatch[3];
    return `${yyyy}-${mm}-${dd}`;
  }
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoMatch) {
    return s;
  }
  return null;
}

export function parseNumericPrice(rawValue) {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue > 0 ? rawValue : null;
  }
  const cleaned = String(rawValue || '')
    .replace(/[$,\s]/g, '')
    .trim();
  if (!cleaned) {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function parseNasdaqHistoricalPayload(payload) {
  const rCode = payload?.status?.rCode;
  if (rCode !== 200) {
    const bMsg = payload?.status?.bMessage || 'unknown';
    throw new Error(`Nasdaq 状态异常: rCode=${rCode}, msg=${bMsg}`);
  }

  const rows = payload?.data?.tradesTable?.rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('Nasdaq 返回 tradesTable.rows 为空');
  }

  const byDate = new Map();
  for (const row of rows) {
    const date = parseNasdaqDate(row?.date);
    const close = parseNumericPrice(row?.close);
    if (date && close !== null) {
      byDate.set(date, close);
    }
  }

  const bars = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }));

  if (bars.length < 2) {
    throw new Error(`Nasdaq 有效历史收盘条数不足（仅 ${bars.length} 条）`);
  }

  return bars;
}

/**
 * Fetch NDX daily close history from Nasdaq official API with full browser headers and up to 3 retries.
 */
export async function fetchNasdaqHistory({
  todayBjt,
  config = {},
  fetchFn,
  sleepFn = sleep,
  logger = console,
} = {}) {
  const maxRetries = config.nasdaqMaxRetries ?? 3;
  const baseDelayMs = config.retryBaseDelayMs ?? 1500;
  const lookbackMonths = config.lookbackMonths ?? 18;
  const fromDate = subtractCalendarMonths(todayBjt, lookbackMonths + 1);
  const toDate = todayBjt;

  const url =
    `https://api.nasdaq.com/api/quote/NDX/historical` +
    `?assetclass=index&fromdate=${fromDate}&todate=${toDate}&limit=9999&offset=0`;

  const errors = [];

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await httpFetch(url, {
        headers: NASDAQ_BROWSER_HEADERS,
        timeoutMs: config.requestTimeoutMs ?? 15000,
        proxyUrl: config.marketProxyUrl,
        noProxyList: config.noProxyList,
        fetchImpl: fetchFn,
      });

      const bodyText = await res.text();
      if (!res.ok) {
        const snippet = bodyText.slice(0, 120).replace(/\s+/g, ' ');
        throw new Error(`HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`);
      }

      let payload;
      try {
        payload = JSON.parse(bodyText);
      } catch {
        throw new Error(`返回非 JSON 内容（可能被 WAF/Akamai 拦截）`);
      }

      const bars = parseNasdaqHistoricalPayload(payload);
      return {
        source: 'nasdaq',
        sourceLabel: 'Nasdaq 官网',
        attempts: attempt,
        bars,
      };
    } catch (err) {
      const msg = err?.message || String(err);
      errors.push(`第${attempt}次: ${msg}`);
      logger.warn?.(`[nasdaq] 第 ${attempt}/${maxRetries} 次请求失败: ${msg}`);

      if (attempt < maxRetries && baseDelayMs > 0) {
        const jitter = Math.floor(Math.random() * 400);
        const delayMs = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
        await sleepFn(delayMs);
      }
    }
  }

  throw new Error(`Nasdaq 官网重试 ${maxRetries} 次均失败（${errors.join('；')}）`);
}
