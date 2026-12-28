import { resolveIndianYahooTicker } from "./symbolService";

export interface IndianCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type MarketDataStatus = "REGULAR" | "DELAYED" | "CLOSED";

export interface IndianQuote {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
  currency: string;
  exchangeName: string;
  marketState: string;
  dataStatus: MarketDataStatus;
  lastUpdated: number;
  isDelayed: boolean;
}

const YAHOO_CHART_BASES = [
  "https://query1.finance.yahoo.com/v8/finance/chart",
  "https://query2.finance.yahoo.com/v8/finance/chart",
];

const YAHOO_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json",
};

function mapIntervalToYahoo(interval: string): {
  yInterval: string;
  yRange: string;
  bucketSeconds?: number;
} {
  switch (interval) {
    case "1m":
      return { yInterval: "1m", yRange: "5d" };
    case "3m":
      return { yInterval: "1m", yRange: "5d", bucketSeconds: 180 };
    case "5m":
      return { yInterval: "5m", yRange: "1mo" };
    case "15m":
      return { yInterval: "15m", yRange: "1mo" };
    case "30m":
      return { yInterval: "30m", yRange: "1mo" };
    case "1h":
      return { yInterval: "1h", yRange: "3mo" };
    case "2h":
      return { yInterval: "1h", yRange: "6mo", bucketSeconds: 7200 };
    case "4h":
      return { yInterval: "1h", yRange: "1y", bucketSeconds: 14400 };
    case "1d":
    case "1D":
      return { yInterval: "1d", yRange: "2y" };
    case "3d":
      return { yInterval: "1d", yRange: "5y", bucketSeconds: 259200 };
    case "1w":
    case "1W":
      return { yInterval: "1wk", yRange: "5y" };
    case "1M":
      return { yInterval: "1mo", yRange: "max" };
    default:
      return { yInterval: "5m", yRange: "1mo" };
  }
}

function getIntervalSeconds(interval: string): number {
  switch (interval) {
    case "1m": return 60;
    case "3m": return 180;
    case "5m": return 300;
    case "15m": return 900;
    case "30m": return 1800;
    case "1h": return 3600;
    case "2h": return 7200;
    case "4h": return 14400;
    case "1d":
    case "1D": return 86400;
    case "3d": return 259200;
    case "1w":
    case "1W": return 604800;
    case "1M": return 2592000;
    default: return 300;
  }
}

// NSE market opens at 09:15 IST = 03:45 UTC (13500s offset from UTC midnight)
const NSE_OPEN_OFFSET_SEC = 3 * 3600 + 45 * 60;
// MCX market opens at 09:00 IST = 03:30 UTC (12600s offset from UTC midnight)
const MCX_OPEN_OFFSET_SEC = 3 * 3600 + 30 * 60;

let cachedUsdInr: { rate: number; fetchedAt: number } | null = null;
const USD_INR_CACHE_MS = 5 * 60_000;

async function fetchLiveUsdInrRate(): Promise<number> {
  if (cachedUsdInr && Date.now() - cachedUsdInr.fetchedAt < USD_INR_CACHE_MS) {
    return cachedUsdInr.rate;
  }
  const res = await fetchYahooWithRetry(`/USDINR%3DX?interval=1d&range=1d`);
  const data = (await res.json()) as YahooChartResponse;
  const meta = data.chart?.result?.[0]?.meta;
  const closes = (data.chart?.result?.[0]?.indicators?.quote?.[0]?.close || []).filter(
    (v): v is number => v != null && Number.isFinite(v)
  );
  const rate = meta?.regularMarketPrice ?? closes[closes.length - 1];
  if (rate == null || !Number.isFinite(rate) || rate <= 0) {
    throw new Error("Could not fetch live USD/INR exchange rate for MCX conversion");
  }
  cachedUsdInr = { rate, fetchedAt: Date.now() };
  return rate;
}

function aggregateCandles(
  candles: IndianCandle[],
  bucketSeconds: number,
  useNseOffset = true,
  customOffsetSec?: number
): IndianCandle[] {
  if (candles.length === 0) return [];
  const buckets = new Map<number, IndianCandle>();
  const offset =
    customOffsetSec !== undefined
      ? customOffsetSec
      : useNseOffset
        ? NSE_OPEN_OFFSET_SEC
        : 0;
  const applyOffset = offset > 0 && bucketSeconds < 86400;
  for (const c of candles) {
    const bt = applyOffset
      ? Math.floor((c.time - offset) / bucketSeconds) * bucketSeconds + offset
      : Math.floor(c.time / bucketSeconds) * bucketSeconds;
    const existing = buckets.get(bt);
    if (!existing) {
      buckets.set(bt, { ...c, time: bt });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Yahoo Finance often appends an unaligned live-tick pseudo-candle at the end
 * (e.g. 13:25:10 instead of 13:25:00). Merge it into the active interval bucket
 * so the chart matches TradingView without a duplicate flat candle.
 */
function normalizeIntradayTail(
  candles: IndianCandle[],
  interval: string,
  useNseOffset = true
): IndianCandle[] {
  if (candles.length < 2) return candles;
  const ivSec = getIntervalSeconds(interval);
  if (ivSec >= 86400) return candles;

  const out = [...candles];
  const last = out[out.length - 1];
  const prev = out[out.length - 2];

  // Yahoo Finance appends a flat post-close tick at 15:30 IST (10:00 UTC) with volume 0 for NSE/BSE.
  if (useNseOffset) {
    const isPostCloseTick =
      last.volume === 0 &&
      last.open === last.high &&
      last.high === last.low &&
      last.low === last.close &&
      (last.time - NSE_OPEN_OFFSET_SEC) % 86400 === 22500; // 6h15m after 09:15 IST = 15:30 IST

    if (isPostCloseTick) {
      out[out.length - 2] = {
        ...prev,
        high: Math.max(prev.high, last.close),
        low: Math.min(prev.low, last.close),
        close: last.close,
      };
      out.pop();
      return out;
    }
  }

  const lastBucket = useNseOffset
    ? Math.floor((last.time - NSE_OPEN_OFFSET_SEC) / ivSec) * ivSec + NSE_OPEN_OFFSET_SEC
    : Math.floor(last.time / ivSec) * ivSec;
  const prevBucket = useNseOffset
    ? Math.floor((prev.time - NSE_OPEN_OFFSET_SEC) / ivSec) * ivSec + NSE_OPEN_OFFSET_SEC
    : Math.floor(prev.time / ivSec) * ivSec;

  if (lastBucket === prevBucket) {
    out[out.length - 2] = {
      ...prev,
      high: Math.max(prev.high, last.high),
      low: Math.min(prev.low, last.low),
      close: last.close,
      volume: Math.max(prev.volume, last.volume),
    };
    out.pop();
  } else if (last.time !== lastBucket) {
    out[out.length - 1] = { ...last, time: lastBucket };
  }
  return out;
}

async function fetchYahooWithRetry(pathAndQuery: string): Promise<Response> {
  let lastError: unknown = null;
  let lastStatus = 500;
  for (const base of YAHOO_CHART_BASES) {
    try {
      const res = await fetch(`${base}${pathAndQuery}`, {
        signal: AbortSignal.timeout(8000),
        headers: YAHOO_HEADERS,
      });
      if (res.ok) return res;
      lastStatus = res.status;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  throw new Error(`Yahoo Finance returned HTTP ${lastStatus}`);
}

interface YahooChartResponse {
  chart?: {
    result?: {
      meta?: {
        symbol?: string;
        currency?: string;
        exchangeName?: string;
        marketState?: string;
        regularMarketPrice?: number;
        regularMarketTime?: number;
        regularMarketDayHigh?: number;
        regularMarketDayLow?: number;
        regularMarketVolume?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        exchangeTimezoneName?: string;
      };
      timestamp?: number[];
      indicators?: {
        quote?: {
          open?: (number | null)[];
          high?: (number | null)[];
          low?: (number | null)[];
          close?: (number | null)[];
          volume?: (number | null)[];
        }[];
      };
    }[];
  };
}

const INDEX_VOLUME_PROXY: Record<string, string> = {
  "^NSEI": "NIFTYBEES.NS",
  "NIFTY1!": "NIFTYBEES.NS",
  "^NSEBANK": "BANKBEES.NS",
  "BANKNIFTY1!": "BANKBEES.NS",
  "^BSESN": "SENSEXETF.NS",
  "SENSEX1!": "SENSEXETF.NS",
  "^CNXIT": "ITBEES.NS",
};

async function fetchRawYahooCandles(
  tickerSymbol: string,
  yInterval: string,
  yRange: string,
  periodWindow?: { period1: number; period2: number }
): Promise<IndianCandle[]> {
  const ticker = encodeURIComponent(tickerSymbol);
  const query = periodWindow
    ? `interval=${yInterval}&period1=${periodWindow.period1}&period2=${periodWindow.period2}`
    : `interval=${yInterval}&range=${yRange}`;
  const res = await fetchYahooWithRetry(`/${ticker}?${query}`);
  const data = (await res.json()) as YahooChartResponse;

  const result = data.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0];
  if (!quote || timestamps.length === 0) {
    return [];
  }

  const raw: IndianCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    if (
      t == null ||
      o == null ||
      h == null ||
      l == null ||
      c == null ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c)
    ) {
      continue;
    }
    raw.push({
      time: t,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: Number(quote.volume?.[i] ?? 0) || 0,
    });
  }
  return raw;
}

function getScrollbackWindowSec(interval: string, endTimeMs: number): {
  period1: number;
  period2: number;
} | null {
  const nowSec = Math.floor(Date.now() / 1000);
  const period2 = Math.floor(endTimeMs / 1000);
  let lookbackDays = 30;
  let maxRetentionDays = 59;

  if (interval === "1m" || interval === "3m") {
    lookbackDays = 7;
    maxRetentionDays = 7;
  } else if (interval === "5m" || interval === "15m" || interval === "30m") {
    lookbackDays = 25;
    maxRetentionDays = 59;
  } else if (interval === "1h" || interval === "2h" || interval === "4h" || interval === "6h" || interval === "12h") {
    lookbackDays = 90;
    maxRetentionDays = 725;
  } else if (interval === "1d" || interval === "1D" || interval === "3d") {
    lookbackDays = 730;
    maxRetentionDays = 3650;
  } else if (interval === "1w" || interval === "1W" || interval === "1M") {
    lookbackDays = 1825;
    maxRetentionDays = 7300;
  }

  const minAllowed = Math.max(0, nowSec - maxRetentionDays * 86400);
  if (period2 <= minAllowed + 60) {
    return null;
  }
  const period1 = Math.max(minAllowed, period2 - lookbackDays * 86400);
  return { period1, period2 };
}

export async function fetchYahooIndianKlines(
  symbol: string,
  interval: string,
  limit: number,
  endTime?: number
): Promise<IndianCandle[]> {
  const mapped = mapIntervalToYahoo(interval);
  const resolvedTicker = resolveIndianYahooTicker(symbol);
  const upperSym = symbol.trim().toUpperCase();
  const isMcx = isMcxCommodityFuture(upperSym);

  // Align MCX 1h/2h/4h bars to IST whole hours (09:00 IST = 03:30 UTC) like TradingView
  // instead of UTC whole hours (e.g. 23:00 IST instead of 23:30 IST).
  const isMcxHour =
    isMcx && (interval === "1h" || interval === "2h" || interval === "4h");
  const yInterval = isMcxHour ? "30m" : mapped.yInterval;
  const yRange = isMcxHour ? "1mo" : mapped.yRange;
  const bucketSeconds = isMcxHour ? getIntervalSeconds(interval) : mapped.bucketSeconds;
  const volProxy = INDEX_VOLUME_PROXY[upperSym] || INDEX_VOLUME_PROXY[resolvedTicker];
  let periodWindow: { period1: number; period2: number } | undefined;
  if (endTime !== undefined) {
    const win = getScrollbackWindowSec(isMcxHour ? "30m" : interval, endTime);
    if (!win) return [];
    periodWindow = win;
  }

  const [raw, proxyRaw, usdInrRate] = await Promise.all([
    fetchRawYahooCandles(resolvedTicker, yInterval, yRange, periodWindow).catch((err) => {
      if (endTime) return [] as IndianCandle[];
      throw err;
    }),
    volProxy
      ? fetchRawYahooCandles(volProxy, yInterval, yRange, periodWindow).catch(() => [] as IndianCandle[])
      : Promise.resolve([] as IndianCandle[]),
    isMcx ? fetchLiveUsdInrRate() : Promise.resolve(1),
  ]);

  if (raw.length === 0) return [];

  let candles = bucketSeconds
    ? aggregateCandles(raw, bucketSeconds, !isMcx, isMcx ? MCX_OPEN_OFFSET_SEC : undefined)
    : normalizeIntradayTail(raw, interval, !isMcx);

  // Convert NYMEX USD futures (CL=F / NG=F) to MCX-equivalent INR prices using live USDINR=X
  if (isMcx && usdInrRate > 0) {
    candles = candles.map((c) => ({
      ...c,
      open: Number((c.open * usdInrRate).toFixed(2)),
      high: Number((c.high * usdInrRate).toFixed(2)),
      low: Number((c.low * usdInrRate).toFixed(2)),
      close: Number((c.close * usdInrRate).toFixed(2)),
    }));
  }

  // Yahoo spot index tickers (^NSEI, ^NSEBANK, ^BSESN, ^CNXIT) do not report reliable
  // share volume (often 0 or tiny dummy values like 3). Enrich from the paired NSE ETF proxy
  // whenever available using bucket-aligned timestamp matching.
  if (volProxy && proxyRaw.length > 0) {
    const proxyCandles = bucketSeconds
      ? aggregateCandles(proxyRaw, bucketSeconds)
      : normalizeIntradayTail(proxyRaw, interval);
    const ivSec = getIntervalSeconds(interval);
    const halfWindow = Math.max(60, Math.floor(ivSec / 2));
    const volByTime = new Map<number, number>();
    for (const pc of proxyCandles) {
      if (pc.volume > 0) volByTime.set(pc.time, pc.volume);
    }
    const proxyTimes = Array.from(volByTime.keys()).sort((a, b) => a - b);

    const findProxyVol = (ts: number): number | undefined => {
      const exact = volByTime.get(ts);
      if (exact !== undefined) return exact;
      // Binary-free fast window scan via nearest timestamp inside half an interval
      let lo = 0;
      let hi = proxyTimes.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (proxyTimes[mid] < ts) lo = mid + 1;
        else hi = mid - 1;
      }
      let bestVol: number | undefined;
      let bestDiff = halfWindow + 1;
      for (const idx of [lo - 1, lo]) {
        if (idx >= 0 && idx < proxyTimes.length) {
          const diff = Math.abs(proxyTimes[idx] - ts);
          if (diff <= halfWindow && diff < bestDiff) {
            bestDiff = diff;
            bestVol = volByTime.get(proxyTimes[idx]);
          }
        }
      }
      return bestVol;
    };

    const hasRealVolume = candles.filter((c) => c.volume > 100).length > candles.length * 0.5;
    if (!hasRealVolume) {
      candles = candles.map((c) => {
        const pv = findProxyVol(c.time);
        return pv !== undefined ? { ...c, volume: pv } : c;
      });
    }
  }

  if (endTime) {
    candles = candles.filter((c) => c.time * 1000 < endTime);
  }
  return candles.slice(-limit);
}

function isMcxCommodityFuture(symbol: string): boolean {
  const upper = symbol.trim().toUpperCase();
  return upper === "CRUDEOIL1!" || upper === "NATURALGAS1!";
}

function isNseBseMarketOpen(nowMs = Date.now(), isMcx = false): boolean {
  // IST = UTC + 5h30m (+330 minutes)
  const ist = new Date(nowMs + 330 * 60_000);
  const day = ist.getUTCDay(); // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (isMcx) {
    // MCX commodity futures trade 09:00 - 23:30 IST
    return mins >= 9 * 60 && mins <= 23 * 60 + 30;
  }
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
}

export async function fetchYahooIndianQuote(symbol: string): Promise<IndianQuote> {
  const resolvedTicker = resolveIndianYahooTicker(symbol);
  const upperSym = symbol.trim().toUpperCase();
  const volProxy = INDEX_VOLUME_PROXY[upperSym] || INDEX_VOLUME_PROXY[resolvedTicker];
  const ticker = encodeURIComponent(resolvedTicker);

  const isMcx = isMcxCommodityFuture(upperSym);
  const [res, proxyVol, usdInrRate] = await Promise.all([
    fetchYahooWithRetry(`/${ticker}?interval=1d&range=5d`),
    volProxy
      ? fetchYahooWithRetry(`/${encodeURIComponent(volProxy)}?interval=1d&range=1d`)
          .then((r) => r.json() as Promise<YahooChartResponse>)
          .then((d) => Number(d.chart?.result?.[0]?.meta?.regularMarketVolume ?? 0) || 0)
          .catch(() => 0)
      : Promise.resolve(0),
    isMcx ? fetchLiveUsdInrRate() : Promise.resolve(1),
  ]);
  const data = (await res.json()) as YahooChartResponse;

  const result = data.chart?.result?.[0];
  const meta = result?.meta;
  const quote = result?.indicators?.quote?.[0];
  const closes = (quote?.close || []).filter((v): v is number => v != null && Number.isFinite(v));
  const highs = (quote?.high || []).filter((v): v is number => v != null && Number.isFinite(v));
  const lows = (quote?.low || []).filter((v): v is number => v != null && Number.isFinite(v));

  const rawLastPrice = meta?.regularMarketPrice ?? closes[closes.length - 1];
  if (rawLastPrice == null || !Number.isFinite(rawLastPrice)) {
    throw new Error(`No quote price available for ${symbol}`);
  }

  // On Yahoo Finance, 1d&range=5d closes[closes.length - 2] is the true previous trading day's official close
  const rawPrevClose =
    closes.length >= 2
      ? closes[closes.length - 2]
      : meta?.previousClose ?? meta?.chartPreviousClose ?? rawLastPrice;

  const mult = isMcx ? usdInrRate : 1;
  const lastPrice = Number((rawLastPrice * mult).toFixed(2));
  const prevClose = Number((rawPrevClose * mult).toFixed(2));
  const priceChange = Number((lastPrice - prevClose).toFixed(2));
  const priceChangePercent = prevClose > 0 ? (priceChange / prevClose) * 100 : 0;
  const marketOpenByHours = isNseBseMarketOpen(Date.now(), isMcx);
  const rawMarketState = (meta?.marketState || "").toUpperCase();
  const marketState = marketOpenByHours ? "REGULAR" : rawMarketState || "CLOSED";
  const dataStatus: MarketDataStatus = marketOpenByHours
    ? "REGULAR"
    : rawMarketState === "REGULAR"
      ? "DELAYED"
      : "CLOSED";

  const rawHigh = meta?.regularMarketDayHigh ?? highs[highs.length - 1] ?? rawLastPrice;
  const rawLow = meta?.regularMarketDayLow ?? lows[lows.length - 1] ?? rawLastPrice;

  return {
    symbol,
    lastPrice,
    priceChange,
    priceChangePercent,
    highPrice: Number((rawHigh * mult).toFixed(2)),
    lowPrice: Number((rawLow * mult).toFixed(2)),
    volume:
      (meta?.regularMarketVolume ?? 0) > 100
        ? (meta?.regularMarketVolume as number)
        : proxyVol || (meta?.regularMarketVolume ?? 0),
    quoteVolume: 0,
    currency: isMcx ? "INR" : meta?.currency || "INR",
    exchangeName: isMcx ? "MCX" : meta?.exchangeName || (symbol.endsWith(".BO") ? "BSE" : "NSE"),
    marketState,
    dataStatus,
    lastUpdated: (meta?.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000,
    isDelayed: true,
  };
}
