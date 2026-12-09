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
      return { yInterval: "30m", yRange: "3mo" };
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

function aggregateCandles(candles: IndianCandle[], bucketSeconds: number): IndianCandle[] {
  if (candles.length === 0) return [];
  const buckets = new Map<number, IndianCandle>();
  const useNseOffset = bucketSeconds < 86400;
  for (const c of candles) {
    const bt = useNseOffset
      ? Math.floor((c.time - NSE_OPEN_OFFSET_SEC) / bucketSeconds) * bucketSeconds + NSE_OPEN_OFFSET_SEC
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
function normalizeIntradayTail(candles: IndianCandle[], interval: string): IndianCandle[] {
  if (candles.length < 2) return candles;
  const ivSec = getIntervalSeconds(interval);
  if (ivSec >= 86400) return candles;

  const out = [...candles];
  const last = out[out.length - 1];
  const prev = out[out.length - 2];
  const lastBucket =
    Math.floor((last.time - NSE_OPEN_OFFSET_SEC) / ivSec) * ivSec + NSE_OPEN_OFFSET_SEC;
  const prevBucket =
    Math.floor((prev.time - NSE_OPEN_OFFSET_SEC) / ivSec) * ivSec + NSE_OPEN_OFFSET_SEC;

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

export async function fetchYahooIndianKlines(
  symbol: string,
  interval: string,
  limit: number,
  endTime?: number
): Promise<IndianCandle[]> {
  const { yInterval, yRange, bucketSeconds } = mapIntervalToYahoo(interval);
  const resolvedTicker = resolveIndianYahooTicker(symbol);
  const ticker = encodeURIComponent(resolvedTicker);
  const res = await fetchYahooWithRetry(`/${ticker}?interval=${yInterval}&range=${yRange}`);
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

  let candles = bucketSeconds
    ? aggregateCandles(raw, bucketSeconds)
    : normalizeIntradayTail(raw, interval);
  if (endTime) {
    candles = candles.filter((c) => c.time * 1000 < endTime);
  }
  return candles.slice(-limit);
}

function isNseBseMarketOpen(nowMs = Date.now()): boolean {
  // IST = UTC + 5h30m (+330 minutes)
  const ist = new Date(nowMs + 330 * 60_000);
  const day = ist.getUTCDay(); // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
}

export async function fetchYahooIndianQuote(symbol: string): Promise<IndianQuote> {
  const resolvedTicker = resolveIndianYahooTicker(symbol);
  const ticker = encodeURIComponent(resolvedTicker);
  const res = await fetchYahooWithRetry(`/${ticker}?interval=1d&range=5d`);
  const data = (await res.json()) as YahooChartResponse;

  const result = data.chart?.result?.[0];
  const meta = result?.meta;
  const quote = result?.indicators?.quote?.[0];
  const closes = (quote?.close || []).filter((v): v is number => v != null && Number.isFinite(v));
  const highs = (quote?.high || []).filter((v): v is number => v != null && Number.isFinite(v));
  const lows = (quote?.low || []).filter((v): v is number => v != null && Number.isFinite(v));

  const lastPrice = meta?.regularMarketPrice ?? closes[closes.length - 1];
  if (lastPrice == null || !Number.isFinite(lastPrice)) {
    throw new Error(`No quote price available for ${symbol}`);
  }

  // On Yahoo Finance, 1d&range=5d closes[closes.length - 2] is the true previous trading day's official close
  const prevClose =
    closes.length >= 2
      ? closes[closes.length - 2]
      : meta?.previousClose ?? meta?.chartPreviousClose ?? lastPrice;

  const priceChange = Number((lastPrice - prevClose).toFixed(2));
  const priceChangePercent = prevClose > 0 ? (priceChange / prevClose) * 100 : 0;
  const marketOpenByHours = isNseBseMarketOpen();
  const rawMarketState = (meta?.marketState || "").toUpperCase();
  const marketState = marketOpenByHours ? "REGULAR" : rawMarketState || "CLOSED";
  const dataStatus: MarketDataStatus = marketOpenByHours
    ? "REGULAR"
    : rawMarketState === "REGULAR"
      ? "DELAYED"
      : "CLOSED";

  return {
    symbol,
    lastPrice,
    priceChange,
    priceChangePercent,
    highPrice: meta?.regularMarketDayHigh ?? highs[highs.length - 1] ?? lastPrice,
    lowPrice: meta?.regularMarketDayLow ?? lows[lows.length - 1] ?? lastPrice,
    volume: meta?.regularMarketVolume ?? 0,
    quoteVolume: 0,
    currency: meta?.currency || "INR",
    exchangeName: meta?.exchangeName || (symbol.endsWith(".BO") ? "BSE" : "NSE"),
    marketState,
    dataStatus,
    lastUpdated: (meta?.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000,
    isDelayed: true,
  };
}
