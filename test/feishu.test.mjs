import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildFeishuSignature,
  buildMarketCard,
  resolveHeaderTemplate,
} from '../src/feishu.mjs';
import { shouldBypassProxy } from '../src/http.mjs';

test('buildFeishuSignature produces valid HMAC-SHA256 base64 signature', () => {
  const secret = 'my-feishu-secret';
  const ts = '1700000000';
  const expected = crypto
    .createHmac('sha256', `${ts}\n${secret}`)
    .update('')
    .digest('base64');

  assert.equal(buildFeishuSignature(secret, ts), expected);
});

test('resolveHeaderTemplate respects cn vs us color schemes', () => {
  assert.equal(resolveHeaderTemplate(100, 'cn'), 'red');
  assert.equal(resolveHeaderTemplate(-100, 'cn'), 'green');
  assert.equal(resolveHeaderTemplate(100, 'us'), 'green');
  assert.equal(resolveHeaderTemplate(-100, 'us'), 'red');
  assert.equal(resolveHeaderTemplate(0, 'cn'), 'grey');
});

test('buildMarketCard includes objective data fields without subjective advice', () => {
  const card = buildMarketCard({
    metrics: {
      lookbackMonths: 18,
      latestDate: '2026-12-11',
      latestClose: 25400.5,
      prevDate: '2026-12-10',
      prevClose: 25200,
      dailyChange: 200.5,
      dailyChangePct: (200.5 / 25200) * 100,
      windowStartDate: '2025-06-11',
      windowTradingDays: 378,
      peakDate: '2026-11-10',
      peakClose: 26000,
      isNewHigh: false,
      drawdownPoints: -599.5,
      drawdownPct: (-599.5 / 26000) * 100,
    },
    sourceMeta: { sourceLabel: 'Nasdaq 官网' },
    pushedAtBjt: '2026-12-14 08:20:01 BJT',
    colorScheme: 'cn',
  });

  assert.equal(card.header.template, 'red');
  assert.match(card.header.title.content, /2026-12-11/);
  const jsonText = JSON.stringify(card);
  assert.match(jsonText, /25,400\.50/);
  assert.match(jsonText, /26,000\.00/);
  assert.match(jsonText, /-2\.31%/);
  assert.match(jsonText, /Nasdaq 官网/);
});

test('shouldBypassProxy bypasses Feishu and domestic fallback domains while routing Nasdaq through proxy', () => {
  const noProxy = [
    'open.feishu.cn',
    'feishu.cn',
    'gtimg.cn',
    'eastmoney.com',
    'localhost',
    '127.0.0.1',
  ];
  assert.equal(
    shouldBypassProxy('https://open.feishu.cn/open-apis/bot/v2/hook/abc', noProxy),
    true,
  );
  assert.equal(
    shouldBypassProxy('https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get', noProxy),
    true,
  );
  assert.equal(
    shouldBypassProxy('https://push2his.eastmoney.com/api/qt/stock/kline/get', noProxy),
    true,
  );
  assert.equal(
    shouldBypassProxy('https://api.nasdaq.com/api/quote/NDX/historical', noProxy),
    false,
  );
});
