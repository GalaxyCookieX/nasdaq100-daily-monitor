import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

let dotEnvLoaded = false;

/**
 * Load key=value pairs from .env into process.env without overriding existing entries.
 */
export function loadDotEnvIfPresent(envPath = path.join(PROJECT_ROOT, '.env')) {
  if (dotEnvLoaded) {
    return;
  }
  dotEnvLoaded = true;

  if (!fs.existsSync(envPath)) {
    return;
  }

  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return fallback;
}

function parseInteger(value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

function parseCsvList(value) {
  if (!value) {
    return [];
  }
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const DEFAULT_NO_PROXY = [
  'open.feishu.cn',
  'feishu.cn',
  'gtimg.cn',
  'eastmoney.com',
  'localhost',
  '127.0.0.1',
];

/**
 * Resolve runtime configuration from process.env (.env loaded lazily).
 */
export function getConfig(overrides = {}) {
  loadDotEnvIfPresent();

  const dataDir = path.resolve(
    overrides.dataDir || process.env.DATA_DIR || path.join(PROJECT_ROOT, 'data'),
  );
  const stateFile = overrides.stateFile || path.join(dataDir, 'state.json');
  const holidayCacheFile =
    overrides.holidayCacheFile || path.join(dataDir, 'cn-holidays-cache.json');

  const rawScheme = String(overrides.colorScheme || process.env.COLOR_SCHEME || 'cn')
    .trim()
    .toLowerCase();
  const colorScheme = rawScheme === 'us' ? 'us' : 'cn';

  const marketProxyUrl = String(
    overrides.marketProxyUrl ??
      process.env.MARKET_PROXY_URL ??
      process.env.HTTPS_PROXY ??
      process.env.https_proxy ??
      process.env.HTTP_PROXY ??
      process.env.http_proxy ??
      '',
  ).trim();

  const noProxyRaw =
    overrides.noProxy ?? process.env.NO_PROXY ?? process.env.no_proxy ?? '';
  const noProxyList = Array.from(
    new Set([...DEFAULT_NO_PROXY, ...parseCsvList(noProxyRaw)]),
  );

  return {
    projectRoot: PROJECT_ROOT,
    dataDir,
    stateFile,
    holidayCacheFile,
    feishuWebhookUrl: String(
      overrides.feishuWebhookUrl ?? process.env.FEISHU_WEBHOOK_URL ?? '',
    ).trim(),
    feishuSecret: String(
      overrides.feishuSecret ?? process.env.FEISHU_SECRET ?? '',
    ).trim(),
    scheduleHour: parseInteger(
      overrides.scheduleHour ?? process.env.SCHEDULE_HOUR,
      8,
      0,
      23,
    ),
    scheduleMinute: parseInteger(
      overrides.scheduleMinute ?? process.env.SCHEDULE_MINUTE,
      20,
      0,
      59,
    ),
    marketProxyUrl,
    noProxyList,
    alertOnFailure: parseBoolean(
      overrides.alertOnFailure ?? process.env.ALERT_ON_FAILURE,
      true,
    ),
    colorScheme,
    cnExtraHolidays: Array.isArray(overrides.cnExtraHolidays)
      ? overrides.cnExtraHolidays
      : parseCsvList(process.env.CN_EXTRA_HOLIDAYS),
    requestTimeoutMs: parseInteger(
      overrides.requestTimeoutMs ?? process.env.NAS_TIMEOUT_MS,
      15000,
      1000,
      120000,
    ),
    lookbackMonths: parseInteger(
      overrides.lookbackMonths ?? process.env.LOOKBACK_MONTHS,
      18,
      1,
      120,
    ),
    nasdaqMaxRetries: parseInteger(
      overrides.nasdaqMaxRetries ?? process.env.NASDAQ_MAX_RETRIES,
      3,
      1,
      10,
    ),
    retryBaseDelayMs: parseInteger(
      overrides.retryBaseDelayMs,
      1500,
      0,
      30000,
    ),
  };
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }
    const text = fs.readFileSync(filePath, 'utf8');
    if (!text.trim()) {
      return fallback;
    }
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmpFile = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`,
  );
  fs.writeFileSync(tmpFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, filePath);
}
