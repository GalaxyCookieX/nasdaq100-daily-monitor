import crypto from 'node:crypto';
import { getBjtDateParts } from './calendar.mjs';
import { httpFetch } from './http.mjs';

/**
 * Compute Feishu Custom Bot v2 HMAC-SHA256 signature.
 */
export function buildFeishuSignature(secret, timestampSec) {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

export function formatNumber(value, decimals = 2) {
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSigned(value, decimals = 2) {
  const num = Number(value);
  if (Math.abs(num) < 0.000001) {
    return formatNumber(0, decimals);
  }
  const sign = num > 0 ? '+' : '-';
  return `${sign}${formatNumber(Math.abs(num), decimals)}`;
}

export function formatSignedPct(value) {
  const num = Number(value);
  if (Math.abs(num) < 0.000001) {
    return '0.00%';
  }
  const sign = num > 0 ? '+' : '-';
  return `${sign}${Math.abs(num).toFixed(2)}%`;
}

export function resolveHeaderTemplate(dailyChange, colorScheme = 'cn') {
  if (Math.abs(dailyChange) < 0.000001) {
    return 'grey';
  }
  const isUp = dailyChange > 0;
  if (colorScheme === 'us') {
    return isUp ? 'green' : 'red';
  }
  return isUp ? 'red' : 'green';
}

/**
 * Build objective Feishu interactive card for Nasdaq-100 daily close and drawdown.
 */
export function buildMarketCard({
  metrics,
  sourceMeta,
  pushedAtBjt = getBjtDateParts().timestampStr,
  colorScheme = 'cn',
}) {
  const template = resolveHeaderTemplate(metrics.dailyChange, colorScheme);
  const drawdownText = metrics.isNewHigh
    ? `**0.00%**\n创近 ${metrics.lookbackMonths} 个月收盘新高`
    : `**${metrics.drawdownPct.toFixed(2)}%**\n较峰值 ${formatSigned(metrics.drawdownPoints)} 点`;

  return {
    config: {
      wide_screen_mode: true,
    },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: `纳斯达克 100（NDX）收盘速报 · ${metrics.latestDate}`,
      },
    },
    elements: [
      {
        tag: 'div',
        fields: [
          {
            is_short: true,
            text: {
              tag: 'lark_md',
              content: `**最新收盘点位**\n**${formatNumber(metrics.latestClose)}**`,
            },
          },
          {
            is_short: true,
            text: {
              tag: 'lark_md',
              content: `**单日涨跌**\n**${formatSigned(metrics.dailyChange)} (${formatSignedPct(metrics.dailyChangePct)})**\n前收：${formatNumber(metrics.prevClose)}`,
            },
          },
        ],
      },
      {
        tag: 'div',
        fields: [
          {
            is_short: true,
            text: {
              tag: 'lark_md',
              content: `**近 ${metrics.lookbackMonths} 个月最高收盘**\n**${formatNumber(metrics.peakClose)}**\n峰值日期：${metrics.peakDate}`,
            },
          },
          {
            is_short: true,
            text: {
              tag: 'lark_md',
              content: `**相对最高水位回调**\n${drawdownText}`,
            },
          },
        ],
      },
      {
        tag: 'hr',
      },
      {
        tag: 'note',
        elements: [
          {
            tag: 'plain_text',
            content:
              `统计区间：${metrics.windowStartDate} ~ ${metrics.latestDate}（${metrics.windowTradingDays} 个交易日）` +
              ` ｜ 数据源：${sourceMeta.sourceLabel} ｜ 推送时间：${pushedAtBjt}`,
          },
        ],
      },
    ],
  };
}

/**
 * Build Feishu alert card when both primary and fallback data sources fail.
 */
export function buildFailureAlertCard({
  todayBjt,
  expectedUsDate,
  nasdaqError,
  fallbackError,
  yahooError,
  occurredAtBjt = getBjtDateParts().timestampStr,
}) {
  const domesticError = fallbackError || yahooError || '未知错误';
  return {
    config: {
      wide_screen_mode: true,
    },
    header: {
      template: 'orange',
      title: {
        tag: 'plain_text',
        content: '⚠️ 纳斯达克 100 行情获取失败告警',
      },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content:
            `**触发日期（北京时间）**：${todayBjt}\n` +
            `**预期美股交易日**：${expectedUsDate || '未知'}\n` +
            `**首选源（Nasdaq 官网）**：${nasdaqError}\n` +
            `**国内备用源（腾讯财经 / 东方财富）**：${domesticError}`,
        },
      },
      {
        tag: 'hr',
      },
      {
        tag: 'note',
        elements: [
          {
            tag: 'plain_text',
            content: `请检查容器外网连通性或 MARKET_PROXY_URL 代理设置 ｜ 时间：${occurredAtBjt}`,
          },
        ],
      },
    ],
  };
}

export function buildTestCard({ occurredAtBjt = getBjtDateParts().timestampStr } = {}) {
  return {
    config: {
      wide_screen_mode: true,
    },
    header: {
      template: 'blue',
      title: {
        tag: 'plain_text',
        content: '✅ 纳斯达克 100 监控机器人连通测试',
      },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content:
            '飞书自定义机器人 Webhook 连通性与签名校验正常。\n' +
            '正式任务将在每个国内 A 股交易日 **08:20（北京时间）** 自动运行。',
        },
      },
      {
        tag: 'note',
        elements: [
          {
            tag: 'plain_text',
            content: `测试时间：${occurredAtBjt}`,
          },
        ],
      },
    ],
  };
}

/**
 * Send interactive card payload to Feishu custom bot webhook.
 */
export async function sendFeishuCard({ card, config, fetchFn } = {}) {
  const webhookUrl = config?.feishuWebhookUrl;
  if (!webhookUrl) {
    throw new Error('FEISHU_WEBHOOK_URL 未配置，无法发送飞书通知');
  }

  const payload = {
    msg_type: 'interactive',
    card,
  };

  if (config.feishuSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    payload.timestamp = timestamp;
    payload.sign = buildFeishuSignature(config.feishuSecret, timestamp);
  }

  const res = await httpFetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: config.requestTimeoutMs ?? 15000,
    proxyUrl: config.marketProxyUrl,
    noProxyList: config.noProxyList,
    fetchImpl: fetchFn,
  });

  const bodyText = await res.text();
  let data;
  try {
    data = JSON.parse(bodyText);
  } catch {
    throw new Error(`飞书接口返回非 JSON (${res.status}): ${bodyText}`);
  }

  if (!res.ok || data.code !== 0) {
    throw new Error(
      `飞书推送失败: HTTP ${res.status}, code=${data.code}, msg=${data.msg || bodyText}`,
    );
  }

  return data;
}
