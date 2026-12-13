import { httpFetch } from '../http.mjs';

const TENCENT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Referer: 'https://gu.qq.com/',
};

export function parseTencentKlinePayload(payload) {
  if (!payload || payload.code !== 0) {
    throw new Error(
      `腾讯财经接口状态异常: code=${payload?.code}, msg=${payload?.msg || 'unknown'}`,
    );
  }

  const symbolNode = payload?.data?.['us.NDX'];
  const rows = symbolNode?.day || symbolNode?.qfqday;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('腾讯财经返回 us.NDX 日线序列为空');
  }

  const byDate = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 3) {
      continue;
    }
    const date = String(row[0] || '').trim();
    const close = Number(row[2]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(close) && close > 0) {
      byDate.set(date, close);
    }
  }

  const bars = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }));

  if (bars.length < 2) {
    throw new Error(`腾讯财经有效历史收盘条数不足（仅 ${bars.length} 条）`);
  }

  return bars;
}

/**
 * Fetch NDX daily close history from Tencent Finance (domestic fallback 1).
 */
export async function fetchTencentHistory({
  config = {},
  fetchFn,
  logger = console,
} = {}) {
  const barCount = Math.max(500, ((config.lookbackMonths ?? 18) + 2) * 25);
  const url = `https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get?param=us.NDX,day,,,${barCount},qfq`;

  const res = await httpFetch(url, {
    headers: TENCENT_HEADERS,
    timeoutMs: config.requestTimeoutMs ?? 15000,
    proxyUrl: config.marketProxyUrl,
    noProxyList: config.noProxyList,
    fetchImpl: fetchFn,
  });

  const bodyText = await res.text();
  if (!res.ok) {
    const snippet = bodyText.slice(0, 120).replace(/\s+/g, ' ');
    const msg = `HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
    logger.warn?.(`[tencent] 请求失败: ${msg}`);
    throw new Error(`腾讯财经请求失败: ${msg}`);
  }

  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw new Error('腾讯财经返回非 JSON 内容');
  }

  const bars = parseTencentKlinePayload(payload);
  return {
    source: 'tencent',
    sourceLabel: '腾讯财经（国内备用）',
    attempts: 1,
    bars,
  };
}
