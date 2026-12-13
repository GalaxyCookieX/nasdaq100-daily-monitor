import { httpFetch } from '../http.mjs';

const EASTMONEY_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Referer: 'https://quote.eastmoney.com/',
};

export function parseEastmoneyKlinePayload(payload) {
  const data = payload?.data;
  if (!data || data.code !== 'NDX100') {
    throw new Error(
      `东方财富返回标的不匹配: code=${data?.code || 'unknown'}, name=${data?.name || 'unknown'}`,
    );
  }

  const klines = data.klines;
  if (!Array.isArray(klines) || klines.length === 0) {
    throw new Error('东方财富返回 klines 序列为空');
  }

  const byDate = new Map();
  for (const line of klines) {
    const parts = String(line || '').split(',');
    if (parts.length < 3) {
      continue;
    }
    const date = parts[0].trim();
    const close = Number(parts[2]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(close) && close > 0) {
      byDate.set(date, close);
    }
  }

  const bars = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }));

  if (bars.length < 2) {
    throw new Error(`东方财富有效历史收盘条数不足（仅 ${bars.length} 条）`);
  }

  return bars;
}

/**
 * Fetch NDX daily close history from Eastmoney (domestic fallback 2).
 */
export async function fetchEastmoneyHistory({
  config = {},
  fetchFn,
  logger = console,
} = {}) {
  const barCount = Math.max(500, ((config.lookbackMonths ?? 18) + 2) * 25);
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get` +
    `?secid=100.NDX100&ut=fa5fd1943c7b386f172d6893dbfba10b` +
    `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55` +
    `&klt=101&fqt=0&end=20500101&lmt=${barCount}`;

  const res = await httpFetch(url, {
    headers: EASTMONEY_HEADERS,
    timeoutMs: config.requestTimeoutMs ?? 15000,
    proxyUrl: config.marketProxyUrl,
    noProxyList: config.noProxyList,
    fetchImpl: fetchFn,
  });

  const bodyText = await res.text();
  if (!res.ok) {
    const snippet = bodyText.slice(0, 120).replace(/\s+/g, ' ');
    const msg = `HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
    logger.warn?.(`[eastmoney] 请求失败: ${msg}`);
    throw new Error(`东方财富请求失败: ${msg}`);
  }

  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw new Error('东方财富返回非 JSON 内容');
  }

  const bars = parseEastmoneyKlinePayload(payload);
  return {
    source: 'eastmoney',
    sourceLabel: '东方财富（国内备用）',
    attempts: 1,
    bars,
  };
}
