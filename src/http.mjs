import { ProxyAgent, fetch as undiciFetch } from 'undici';

const proxyAgentCache = new Map();

function getProxyAgent(proxyUrl) {
  if (!proxyAgentCache.has(proxyUrl)) {
    proxyAgentCache.set(proxyUrl, new ProxyAgent(proxyUrl));
  }
  return proxyAgentCache.get(proxyUrl);
}

/**
 * Determine whether targetUrl matches any NO_PROXY entry (exact host or domain suffix).
 */
export function shouldBypassProxy(targetUrl, noProxyList = []) {
  if (!noProxyList || noProxyList.length === 0) {
    return false;
  }

  let hostname;
  try {
    hostname = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }

  for (const rawEntry of noProxyList) {
    const entry = String(rawEntry).trim().toLowerCase();
    if (!entry) {
      continue;
    }
    if (entry === '*') {
      return true;
    }
    const cleanEntry = entry.startsWith('.') ? entry.slice(1) : entry;
    const hostOnly = cleanEntry.split(':')[0];
    if (!hostOnly) {
      continue;
    }
    if (hostname === hostOnly || hostname.endsWith(`.${hostOnly}`)) {
      return true;
    }
  }

  return false;
}

/**
 * Perform HTTP request with timeout and optional proxy routing (honoring NO_PROXY).
 */
export async function httpFetch(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15000,
    proxyUrl = '',
    noProxyList = [],
    fetchImpl = undiciFetch,
  } = options;

  const fetchOptions = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };

  if (body !== undefined) {
    fetchOptions.body = body;
  }

  if (proxyUrl && !shouldBypassProxy(url, noProxyList)) {
    fetchOptions.dispatcher = getProxyAgent(proxyUrl);
  }

  return fetchImpl(url, fetchOptions);
}

export function sleep(ms) {
  if (!ms || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}
