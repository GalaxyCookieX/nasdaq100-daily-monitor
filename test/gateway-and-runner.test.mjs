import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../src/config.mjs';
import { runDailyCheck } from '../src/runner.mjs';
import { fetchMarketHistory } from '../src/sources/gateway.mjs';
import { fetchNasdaqHistory } from '../src/sources/nasdaq.mjs';

function makeTempConfig(extra = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ndx-monitor-test-'));
  return getConfig({
    dataDir: tmpDir,
    feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook',
    feishuSecret: 'secret-123',
    retryBaseDelayMs: 0,
    ...extra,
  });
}

function makeNasdaqResponse(rows, status = 200) {
  return new Response(
    JSON.stringify({
      data: {
        tradesTable: { rows },
      },
      status: { rCode: 200, bMessage: null },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function makeTencentResponse(rows, status = 200) {
  return new Response(
    JSON.stringify({
      code: 0,
      msg: '',
      data: {
        'us.NDX': {
          day: rows,
        },
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function makeEastmoneyResponse(klines, code = 'NDX100', status = 200) {
  return new Response(
    JSON.stringify({
      rc: 0,
      data: {
        code,
        name: '纳斯达克100',
        klines,
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

const silentLogger = { info() {}, warn() {}, error() {} };

test('fetchNasdaqHistory retries up to 3 times on 403/blocks and sends full browser headers', async () => {
  let nasdaqCalls = 0;
  let capturedHeaders = null;

  const mockFetch = async (url, opts) => {
    assert.match(url, /^https:\/\/api\.nasdaq\.com\/api\/quote\/NDX\/historical/);
    capturedHeaders = opts.headers;
    nasdaqCalls += 1;
    if (nasdaqCalls < 3) {
      return new Response('Access Denied', { status: 403 });
    }
    return makeNasdaqResponse([
      { date: '12/11/2026', close: '26,312.85' },
      { date: '12/10/2026', close: '25,980.12' },
    ]);
  };

  const config = makeTempConfig();
  const result = await fetchNasdaqHistory({
    todayBjt: '2026-12-14',
    config,
    fetchFn: mockFetch,
    sleepFn: async () => {},
    logger: silentLogger,
  });

  assert.equal(nasdaqCalls, 3);
  assert.equal(result.source, 'nasdaq');
  assert.equal(result.attempts, 3);
  assert.equal(result.bars.at(-1).date, '2026-12-11');
  assert.equal(result.bars.at(-1).close, 26312.85);
  assert.equal(capturedHeaders.Origin, 'https://www.nasdaq.com');
  assert.ok(capturedHeaders['User-Agent'].includes('Mozilla/5.0'));
});

test('gateway falls back to Tencent after 3 Nasdaq failures and always retries Nasdaq on next run', async () => {
  const calls = [];
  let failNasdaq = true;

  const mockFetch = async (url) => {
    calls.push(url);
    if (url.startsWith('https://api.nasdaq.com/')) {
      if (failNasdaq) {
        return new Response('<html>Akamai Challenge</html>', { status: 403 });
      }
      return makeNasdaqResponse([
        { date: '12/10/2026', close: '25,980.12' },
        { date: '12/11/2026', close: '26,312.85' },
      ]);
    }
    if (url.startsWith('https://web.ifzq.gtimg.cn/')) {
      return makeTencentResponse([
        ['2026-12-10', '26588.46', '25980.12', '26995.00', '25946.64'],
        ['2026-12-11', '26015.51', '26312.85', '26496.61', '25946.83'],
      ]);
    }
    throw new Error(`Unexpected url ${url}`);
  };

  const config = makeTempConfig();
  const first = await fetchMarketHistory({
    todayBjt: '2026-12-14',
    latestExpectedUsDate: '2026-12-11',
    config,
    fetchFn: mockFetch,
    sleepFn: async () => {},
    logger: silentLogger,
  });

  assert.equal(first.source, 'tencent');
  assert.equal(first.sourceLabel, '腾讯财经（国内备用）');
  assert.equal(calls.filter((u) => u.includes('api.nasdaq.com')).length, 3);
  assert.equal(calls.filter((u) => u.includes('web.ifzq.gtimg.cn')).length, 1);

  // Second run MUST start from Nasdaq again
  failNasdaq = false;
  calls.length = 0;
  const second = await fetchMarketHistory({
    todayBjt: '2026-12-14',
    latestExpectedUsDate: '2026-12-11',
    config,
    fetchFn: mockFetch,
    sleepFn: async () => {},
    logger: silentLogger,
  });

  assert.equal(second.source, 'nasdaq');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /api\.nasdaq\.com/);
});

test('gateway falls back to Eastmoney (100.NDX100) when both Nasdaq and Tencent fail', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.startsWith('https://api.nasdaq.com/')) {
      return new Response('blocked', { status: 403 });
    }
    if (url.startsWith('https://web.ifzq.gtimg.cn/')) {
      return new Response('upstream error', { status: 502 });
    }
    if (url.startsWith('https://push2his.eastmoney.com/')) {
      assert.match(url, /secid=100\.NDX100/);
      return makeEastmoneyResponse([
        '2026-12-10,26588.46,25980.12,26995.00,25946.64',
        '2026-12-11,26015.51,26312.85,26496.61,25946.83',
      ]);
    }
    throw new Error(`Unexpected url ${url}`);
  };

  const config = makeTempConfig();
  const result = await fetchMarketHistory({
    todayBjt: '2026-12-14',
    latestExpectedUsDate: '2026-12-11',
    config,
    fetchFn: mockFetch,
    sleepFn: async () => {},
    logger: silentLogger,
  });

  assert.equal(result.source, 'eastmoney');
  assert.equal(result.sourceLabel, '东方财富（国内备用）');
  assert.equal(result.bars.at(-1).close, 26312.85);
  assert.equal(calls.filter((u) => u.includes('api.nasdaq.com')).length, 3);
  assert.equal(calls.filter((u) => u.includes('web.ifzq.gtimg.cn')).length, 1);
  assert.equal(calls.filter((u) => u.includes('push2his.eastmoney.com')).length, 1);
});

test('gateway probes domestic fallback when Nasdaq data lags behind expected US trade date', async () => {
  const mockFetch = async (url) => {
    if (url.startsWith('https://api.nasdaq.com/')) {
      return makeNasdaqResponse([
        { date: '12/09/2026', close: '26,852.44' },
        { date: '12/10/2026', close: '25,980.12' },
      ]);
    }
    if (url.startsWith('https://web.ifzq.gtimg.cn/')) {
      return makeTencentResponse([
        ['2026-12-10', '26588.46', '25980.12', '26995.00', '25946.64'],
        ['2026-12-11', '26015.51', '26312.85', '26496.61', '25946.83'],
      ]);
    }
    throw new Error(`Unexpected url ${url}`);
  };

  const config = makeTempConfig();
  const res = await fetchMarketHistory({
    todayBjt: '2026-12-14',
    latestExpectedUsDate: '2026-12-11',
    config,
    fetchFn: mockFetch,
    sleepFn: async () => {},
    logger: silentLogger,
  });

  assert.equal(res.source, 'tencent');
  assert.match(res.sourceLabel, /腾讯财经（国内备用：Nasdaq 历史表暂未更新）/);
  assert.equal(res.bars.at(-1).date, '2026-12-11');
});

test('runner skips non-trading days, avoids duplicate pushes, and alerts when all 3 sources fail', async () => {
  const sentPayloads = [];
  const config = makeTempConfig();

  const mockFetch = async (url, opts) => {
    if (url.startsWith('https://open.feishu.cn/')) {
      sentPayloads.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), {
        status: 200,
      });
    }
    if (url.startsWith('https://api.nasdaq.com/')) {
      return makeNasdaqResponse([
        { date: '12/10/2026', close: '25,980.12' },
        { date: '12/11/2026', close: '26,312.85' },
      ]);
    }
    throw new Error('Unexpected fetch');
  };

  // Domestic holiday (2026-10-01) skipped silently
  const holidaySkip = await runDailyCheck({
    dateOverride: '2026-10-01',
    config,
    deps: { fetchFn: mockFetch, sleepFn: async () => {}, logger: silentLogger },
  });
  assert.equal(holidaySkip.status, 'skipped');
  assert.equal(holidaySkip.reason, 'not_domestic_trading_day');

  // US holiday overnight (2026-01-20 BJT, overnight MLK Day) skipped silently
  const usHolidaySkip = await runDailyCheck({
    dateOverride: '2026-01-20',
    config,
    deps: { fetchFn: mockFetch, sleepFn: async () => {}, logger: silentLogger },
  });
  assert.equal(usHolidaySkip.status, 'skipped');
  assert.equal(usHolidaySkip.reason, 'us_market_closed');

  // Regular Monday (2026-12-14 BJT) pushes Friday (2026-12-11) close
  const pushed = await runDailyCheck({
    dateOverride: '2026-12-14',
    config,
    deps: { fetchFn: mockFetch, sleepFn: async () => {}, logger: silentLogger },
  });
  assert.equal(pushed.status, 'pushed');
  assert.equal(sentPayloads.length, 1);
  assert.equal(pushed.metrics.latestDate, '2026-12-11');

  // Re-running on same day hits idempotency lock
  const duplicate = await runDailyCheck({
    dateOverride: '2026-12-14',
    config,
    deps: { fetchFn: mockFetch, sleepFn: async () => {}, logger: silentLogger },
  });
  assert.equal(duplicate.status, 'skipped');
  assert.equal(duplicate.reason, 'already_pushed');
  assert.equal(sentPayloads.length, 1);

  // All 3 sources failure sends alert card when alertOnFailure=true
  const failFetch = async (url, opts) => {
    if (url.startsWith('https://open.feishu.cn/')) {
      sentPayloads.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), {
        status: 200,
      });
    }
    return new Response('blocked', { status: 403 });
  };

  await assert.rejects(
    runDailyCheck({
      dateOverride: '2026-12-15',
      config,
      deps: { fetchFn: failFetch, sleepFn: async () => {}, logger: silentLogger },
    }),
    /全部数据源均获取失败/,
  );
  assert.equal(sentPayloads.length, 2);
  assert.equal(sentPayloads[1].card.header.template, 'orange');
  assert.match(
    JSON.stringify(sentPayloads[1].card),
    /国内备用源（腾讯财经 \/ 东方财富）/,
  );

  // When alertOnFailure=false, no alert card sent
  const noAlertConfig = makeTempConfig({ alertOnFailure: false });
  await assert.rejects(
    runDailyCheck({
      dateOverride: '2026-12-15',
      config: noAlertConfig,
      deps: { fetchFn: failFetch, sleepFn: async () => {}, logger: silentLogger },
    }),
    /全部数据源均获取失败/,
  );
  assert.equal(sentPayloads.length, 2);
});
