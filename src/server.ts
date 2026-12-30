import http from "http";
import express from "express";
import cors from "cors";
import WebSocket from "ws";
import dotenv from "dotenv";
import { TelegramService } from "./services/telegramService";
import { SignalNotificationService } from "./services/signalNotificationService";
import { SignalDeduplicationService } from "./services/signalDeduplicationService";
import { AuthService, type SafeUser, type UserRole } from "./services/authService";
import { PineScriptService } from "./services/pineScriptService";
import { UserWorkspaceService } from "./services/userWorkspaceService";
import { initPostgres } from "./db/postgres";
import indianMarketRouter from "./routes/indianMarket";
import liquidityHeatmapRouter from "./routes/liquidityHeatmap";
import { isIndianSymbol } from "./services/indianMarket/symbolService";
import { getIndianKlines, getIndianQuote } from "./services/indianMarket/marketDataService";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// ── In-Memory Rate Limiting for Security ─────────────────────────────
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function rateLimiter(maxRequests = 60, windowMs = 60_000) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || "anonymous";
    const now = Date.now();
    const entry = rateLimitMap.get(ip) || { count: 0, resetAt: now + windowMs };

    if (now > entry.resetAt) {
      entry.count = 1;
      entry.resetAt = now + windowMs;
      rateLimitMap.set(ip, entry);
      return next();
    }

    if (entry.count >= maxRequests) {
      return res.status(429).json({
        error: "Too Many Requests",
        message: "Rate limit exceeded. Please wait a moment before retrying.",
        retryAfterMs: entry.resetAt - now,
      });
    }

    entry.count += 1;
    rateLimitMap.set(ip, entry);
    next();
  };
}

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;

// Primary & Fallback Market Data Endpoints
const BINANCE_APIS = [
  process.env.BINANCE_API,
  "https://data-api.binance.vision",
  "https://api.binance.com",
  "https://api1.binance.com",
  "https://api3.binance.com",
].filter(Boolean) as string[];

const BYBIT_API = "https://api.bybit.com";
const BYBIT_WS = "wss://stream.bybit.com/v5/public/spot";

const allowedIntervals = [
  "1m", "3m", "5m", "15m", "30m",
  "1h", "2h", "4h", "6h", "8h", "12h",
  "1d", "3d", "1w", "1M",
];

// Helper to convert standard intervals (e.g. "1h", "1d") to Bybit format
function toBybitInterval(interval: string): string {
  const map: Record<string, string> = {
    "1m": "1",
    "3m": "3",
    "5m": "5",
    "15m": "15",
    "30m": "30",
    "1h": "60",
    "2h": "120",
    "4h": "240",
    "6h": "360",
    "12h": "720",
    "1d": "D",
    "1w": "W",
    "1M": "M",
  };
  return map[interval] || "60";
}

// Fetch with automatic timeout to prevent hanging requests
async function fetchWithTimeout(
  url: string,
  timeoutMs = 8000,
  init: RequestInit = {}
): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

// Short-lived response cache + in-flight deduplication + stale-on-error fallback
const responseCache = new Map<string, { data: unknown; ts: number }>();
const inflightRequests = new Map<string, Promise<unknown>>();

async function cachedFetch<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>
): Promise<T> {
  const now = Date.now();
  const cached = responseCache.get(key);
  if (cached && now - cached.ts < ttlMs) {
    return cached.data as T;
  }

  const existing = inflightRequests.get(key);
  if (existing) {
    return existing as Promise<T>;
  }

  const promise = (async () => {
    try {
      const data = await fetcher();
      responseCache.set(key, { data, ts: Date.now() });
      return data;
    } catch (err) {
      if (cached) {
        return cached.data as T;
      }
      throw err;
    } finally {
      inflightRequests.delete(key);
    }
  })();

  inflightRequests.set(key, promise);
  return promise;
}

function cleanSymbol(value: unknown): string {
  return String(value ?? "BTCUSDT").toUpperCase().replace(/[^A-Z0-9.^&!-]/g, "");
}

function cleanInterval(value: unknown): string {
  const interval = String(value ?? "1m");
  return allowedIntervals.includes(interval) ? interval : "1m";
}

interface AuthenticatedRequest extends express.Request {
  authUser?: SafeUser;
}

function extractBearerToken(req: express.Request): string {
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) {
    return header.slice(7).trim();
  }
  return "";
}

const YAHOO_CHART_APIS = [
  "https://query1.finance.yahoo.com/v8/finance/chart",
  "https://query2.finance.yahoo.com/v8/finance/chart",
];
const YAHOO_REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json",
};
const FASTFOREX_API = "https://api.fastforex.io";
const FASTFOREX_API_KEY = process.env.FASTFOREX_API_KEY || "";

const FOREX_FIAT_CODES = new Set([
  "USD", "EUR", "GBP", "JPY", "INR", "AUD", "CAD", "CHF", "NZD", "CNH", "SGD", "HKD",
]);

const FOREX_PAIRS: { symbol: string; baseAsset: string; quoteAsset: string }[] = [
  { symbol: "NASDAQ", baseAsset: "NASDAQ", quoteAsset: "USD" },
  { symbol: "US100", baseAsset: "US100", quoteAsset: "USD" },
  { symbol: "DJI", baseAsset: "DJI", quoteAsset: "USD" },
  { symbol: "US30", baseAsset: "US30", quoteAsset: "USD" },
  { symbol: "DXY", baseAsset: "DXY", quoteAsset: "USD" },
  { symbol: "GOLD", baseAsset: "GOLD", quoteAsset: "USD" },
  { symbol: "XAUUSD", baseAsset: "XAU", quoteAsset: "USD" },
  { symbol: "SILVER", baseAsset: "SILVER", quoteAsset: "USD" },
  { symbol: "XAGUSD", baseAsset: "XAG", quoteAsset: "USD" },
  { symbol: "XAUTUSD", baseAsset: "XAUT", quoteAsset: "USD" },
  { symbol: "GBPUSD", baseAsset: "GBP", quoteAsset: "USD" },
  { symbol: "USDINR", baseAsset: "USD", quoteAsset: "INR" },
  { symbol: "USDJPY", baseAsset: "USD", quoteAsset: "JPY" },
  { symbol: "EURUSD", baseAsset: "EUR", quoteAsset: "USD" },
  { symbol: "AUDUSD", baseAsset: "AUD", quoteAsset: "USD" },
  { symbol: "USDCAD", baseAsset: "USD", quoteAsset: "CAD" },
  { symbol: "USDCHF", baseAsset: "USD", quoteAsset: "CHF" },
  { symbol: "NZDUSD", baseAsset: "NZD", quoteAsset: "USD" },
  { symbol: "EURGBP", baseAsset: "EUR", quoteAsset: "GBP" },
  { symbol: "EURJPY", baseAsset: "EUR", quoteAsset: "JPY" },
  { symbol: "GBPJPY", baseAsset: "GBP", quoteAsset: "JPY" },
  { symbol: "EURINR", baseAsset: "EUR", quoteAsset: "INR" },
  { symbol: "GBPINR", baseAsset: "GBP", quoteAsset: "INR" },
  { symbol: "JPYINR", baseAsset: "JPY", quoteAsset: "INR" },
  { symbol: "AUDJPY", baseAsset: "AUD", quoteAsset: "JPY" },
  { symbol: "CADJPY", baseAsset: "CAD", quoteAsset: "JPY" },
  { symbol: "CHFJPY", baseAsset: "CHF", quoteAsset: "JPY" },
  { symbol: "EURAUD", baseAsset: "EUR", quoteAsset: "AUD" },
  { symbol: "GBPAUD", baseAsset: "GBP", quoteAsset: "AUD" },
  { symbol: "EURCAD", baseAsset: "EUR", quoteAsset: "CAD" },
  { symbol: "GBPCAD", baseAsset: "GBP", quoteAsset: "CAD" },
  { symbol: "AUDCAD", baseAsset: "AUD", quoteAsset: "CAD" },
  { symbol: "USDCNH", baseAsset: "USD", quoteAsset: "CNH" },
  { symbol: "USDSGD", baseAsset: "USD", quoteAsset: "SGD" },
  { symbol: "USDHKD", baseAsset: "USD", quoteAsset: "HKD" },
];

const YAHOO_SYMBOL_MAP: Record<string, string> = {
  NASDAQ: "NQ=F",
  US100: "NQ=F",
  DJI: "YM=F",
  US30: "YM=F",
  DXY: "DX-Y.NYB",
  GOLD: "GC=F",
  XAUUSD: "GC=F",
  SILVER: "SI=F",
  XAGUSD: "SI=F",
  XAUTUSD: "XAUT-USD",
};

function toYahooTicker(symbol: string): string {
  return YAHOO_SYMBOL_MAP[symbol] || `${symbol}=X`;
}

const FOREX_SYMBOL_SET = new Set(FOREX_PAIRS.map((p) => p.symbol));

function getSpotMetalMeta(symbol: string): {
  biquoteSymbol: string;
  fastForexBase: string;
  yahooFallback: string;
} | null {
  if (symbol === "GOLD" || symbol === "XAUUSD") {
    return { biquoteSymbol: "XAUUSD", fastForexBase: "XAU", yahooFallback: "XAUUSD" };
  }
  if (symbol === "SILVER" || symbol === "XAGUSD") {
    return { biquoteSymbol: "XAGUSD", fastForexBase: "XAG", yahooFallback: "XAGUSD" };
  }
  return null;
}

function isGoldSymbol(symbol: string): boolean {
  return getSpotMetalMeta(symbol) !== null;
}

function intervalToSeconds(interval: string): number {
  const map: Record<string, number> = {
    "1m": 60,
    "3m": 180,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "2h": 7200,
    "4h": 14400,
    "6h": 21600,
    "8h": 28800,
    "12h": 43200,
    "1d": 86400,
    "3d": 259200,
    "1w": 604800,
    "1M": 2592000,
  };
  return map[interval] || 3600;
}

async function fetchFastForexSpot(from: string, to: string): Promise<number | null> {
  if (!FASTFOREX_API_KEY) return null;
  try {
    const url = `${FASTFOREX_API}/fetch-one?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const res = await fetchWithTimeout(url, 3500, {
      headers: { Authorization: `Bearer ${FASTFOREX_API_KEY}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: Record<string, number> };
    const val = data?.result?.[to];
    return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

const BIQUOTE_BASE_API = "https://biquote.io/api";

function toBiquoteInterval(interval: string): {
  bInterval: string;
  bucketSeconds?: number;
  fetchMultiplier: number;
} {
  switch (interval) {
    case "1m":
      return { bInterval: "1m", fetchMultiplier: 1 };
    case "3m":
      return { bInterval: "1m", bucketSeconds: 180, fetchMultiplier: 3 };
    case "5m":
      return { bInterval: "5m", fetchMultiplier: 1 };
    case "15m":
      return { bInterval: "15m", fetchMultiplier: 1 };
    case "30m":
      return { bInterval: "30m", fetchMultiplier: 1 };
    case "1h":
      return { bInterval: "1h", fetchMultiplier: 1 };
    case "2h":
      return { bInterval: "1h", bucketSeconds: 7200, fetchMultiplier: 2 };
    case "4h":
      return { bInterval: "4h", fetchMultiplier: 1 };
    case "6h":
      return { bInterval: "1h", bucketSeconds: 21600, fetchMultiplier: 6 };
    case "8h":
      return { bInterval: "4h", bucketSeconds: 28800, fetchMultiplier: 2 };
    case "12h":
      return { bInterval: "4h", bucketSeconds: 43200, fetchMultiplier: 3 };
    case "1d":
      return { bInterval: "1d", fetchMultiplier: 1 };
    case "3d":
      return { bInterval: "1d", bucketSeconds: 259200, fetchMultiplier: 3 };
    case "1w":
      return { bInterval: "1w", fetchMultiplier: 1 };
    case "1M":
      return { bInterval: "1M", fetchMultiplier: 1 };
    default:
      return { bInterval: "1h", fetchMultiplier: 1 };
  }
}

let biquoteCooldownUntil = 0;
const BIQUOTE_COOLDOWN_MS = 5 * 60_000;

async function fetchBiquoteKlines(
  biquoteSymbol: string,
  interval: string,
  limit: number,
  endTime?: number
): Promise<OhlcvCandle[]> {
  if (Date.now() < biquoteCooldownUntil) {
    return [];
  }
  const { bInterval, bucketSeconds, fetchMultiplier } = toBiquoteInterval(interval);
  const reqLimit = Math.min(1000, limit * fetchMultiplier + (endTime ? 200 : 10));
  let url = `${BIQUOTE_BASE_API}/${encodeURIComponent(biquoteSymbol)}/ohlc?interval=${bInterval}&limit=${reqLimit}`;
  if (endTime) {
    url += `&to=${encodeURIComponent(new Date(endTime).toISOString())}`;
  }

  let res: Response;
  try {
    res = await fetchWithTimeout(url, 3000);
  } catch (err) {
    biquoteCooldownUntil = Date.now() + BIQUOTE_COOLDOWN_MS;
    throw err;
  }
  if (!res.ok) {
    throw new Error(`biquote.io returned ${res.status}`);
  }

  const data = (await res.json()) as {
    bars?: {
      openTime: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume?: number;
      tickVolume?: number;
    }[];
  };
  const bars = Array.isArray(data.bars) ? data.bars : [];
  if (bars.length === 0) return [];

  let candles: OhlcvCandle[] = bars
    .map((b) => ({
      time: Math.floor(Date.parse(b.openTime) / 1000),
      open: Number(b.open),
      high: Number(b.high),
      low: Number(b.low),
      close: Number(b.close),
      volume: Number(b.tickVolume ?? b.volume ?? 0) || 0,
    }))
    .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close))
    .reverse();

  if (bucketSeconds) {
    candles = aggregateCandles(candles, bucketSeconds);
  }
  if (endTime) {
    candles = candles.filter((c) => c.time * 1000 < endTime);
  }
  return candles.slice(-limit);
}

async function fetchBiquoteTicker(
  biquoteSymbol: string,
  displaySymbol: string,
  spotOverride: number | null = null
) {
  const res = await fetchWithTimeout(
    `${BIQUOTE_BASE_API}/${encodeURIComponent(biquoteSymbol)}/ohlc?interval=1d&limit=3`,
    8000
  );
  if (!res.ok) {
    throw new Error(`biquote.io returned ${res.status}`);
  }
  const data = (await res.json()) as {
    bars?: {
      open: number;
      high: number;
      low: number;
      close: number;
      tickVolume?: number;
    }[];
  };
  const bars = Array.isArray(data.bars) ? data.bars : [];
  if (bars.length === 0) {
    throw new Error("biquote.io returned empty ticker bars");
  }
  const today = bars[0];
  const prev = bars[1] ?? today;
  const lastPrice = spotOverride !== null ? spotOverride : Number(today.close);
  const prevClose = Number(prev.close);
  const priceChange = Number((lastPrice - prevClose).toFixed(5));
  const priceChangePercent = prevClose > 0 ? (priceChange / prevClose) * 100 : 0;
  return {
    symbol: displaySymbol,
    lastPrice,
    priceChange,
    priceChangePercent,
    highPrice: Math.max(Number(today.high), lastPrice),
    lowPrice: Math.min(Number(today.low), lastPrice),
    volume: Number(today.tickVolume ?? 0),
    quoteVolume: 0,
  };
}

async function fetchSpotGoldKlines(
  symbol: string,
  interval: string,
  limit: number,
  endTime?: number
): Promise<OhlcvCandle[]> {
  const metal = getSpotMetalMeta(symbol) ?? {
    biquoteSymbol: "XAUUSD",
    fastForexBase: "XAU",
    yahooFallback: "XAUUSD",
  };
  try {
    const [candles, spot] = await Promise.all([
      fetchBiquoteKlines(metal.biquoteSymbol, interval, limit, endTime),
      !endTime ? fetchFastForexSpot(metal.fastForexBase, "USD") : Promise.resolve(null),
    ]);

    if (candles.length > 0) {
      if (spot !== null && !endTime) {
        const last = candles[candles.length - 1];
        candles[candles.length - 1] = {
          ...last,
          high: Math.max(last.high, spot),
          low: Math.min(last.low, spot),
          close: spot,
        };
      }
      return candles;
    }
  } catch (err) {
    console.warn("biquote.io unavailable for 5m, using Yahoo Finance:", err instanceof Error ? err.message : err);
  }

  return fetchYahooForexKlines(metal.yahooFallback, interval, limit, endTime);
}

async function fetchSpotGoldTicker(symbol: string) {
  const metal = getSpotMetalMeta(symbol) ?? {
    biquoteSymbol: "XAUUSD",
    fastForexBase: "XAU",
    yahooFallback: "XAUUSD",
  };
  const spot = await fetchFastForexSpot(metal.fastForexBase, "USD");
  try {
    return await fetchBiquoteTicker(metal.biquoteSymbol, symbol, spot);
  } catch {
    /* fallback to Yahoo / FastForex */
  }
  try {
    return await fetchYahooForexTicker(symbol);
  } catch (err) {
    if (spot !== null) {
      return {
        symbol,
        lastPrice: spot,
        priceChange: 0,
        priceChangePercent: 0,
        highPrice: spot,
        lowPrice: spot,
        volume: 0,
        quoteVolume: 0,
      };
    }
    throw err;
  }
}

function isForexSymbol(symbol: string): boolean {
  if (FOREX_SYMBOL_SET.has(symbol) || symbol in YAHOO_SYMBOL_MAP) return true;
  if (symbol.length === 6) {
    const base = symbol.slice(0, 3);
    const quote = symbol.slice(3, 6);
    return FOREX_FIAT_CODES.has(base) && FOREX_FIAT_CODES.has(quote) && base !== quote;
  }
  return false;
}

function toCryptoExchangeSymbol(symbol: string): string {
  if (
    !isForexSymbol(symbol) &&
    symbol.endsWith("USD") &&
    !symbol.endsWith("TUSD") &&
    !symbol.endsWith("FDUSD") &&
    !symbol.endsWith("BUSD") &&
    !symbol.endsWith("PYUSD")
  ) {
    return `${symbol}T`;
  }
  return symbol;
}

function toYahooIntervalAndRange(interval: string): {
  yInterval: string;
  yRange: string;
  bucketSeconds?: number;
} {
  switch (interval) {
    case "1m":
      return { yInterval: "1m", yRange: "5d" };
    case "3m":
      return { yInterval: "2m", yRange: "5d" };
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
      return { yInterval: "1h", yRange: "6mo", bucketSeconds: 14400 };
    case "6h":
      return { yInterval: "1h", yRange: "1y", bucketSeconds: 21600 };
    case "12h":
      return { yInterval: "1h", yRange: "1y", bucketSeconds: 43200 };
    case "1d":
      return { yInterval: "1d", yRange: "2y" };
    case "3d":
      return { yInterval: "1d", yRange: "5y", bucketSeconds: 259200 };
    case "1w":
      return { yInterval: "1wk", yRange: "5y" };
    case "1M":
      return { yInterval: "1mo", yRange: "10y" };
    default:
      return { yInterval: "1h", yRange: "3mo" };
  }
}

interface OhlcvCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function aggregateCandles(candles: OhlcvCandle[], bucketSeconds: number): OhlcvCandle[] {
  const buckets = new Map<number, OhlcvCandle>();
  for (const c of candles) {
    const key = Math.floor(c.time / bucketSeconds) * bucketSeconds;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...c, time: key });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

async function fetchYahooChart(pathAndQuery: string): Promise<Response> {
  let lastStatus = 500;
  let lastErr: unknown = null;
  for (const base of YAHOO_CHART_APIS) {
    try {
      const response = await fetchWithTimeout(`${base}${pathAndQuery}`, 8000, {
        headers: YAHOO_REQUEST_HEADERS,
      });
      if (response.ok) return response;
      lastStatus = response.status;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  throw new Error(`Yahoo Finance returned ${lastStatus}`);
}

function normalizeForexIntradayTail(
  candles: OhlcvCandle[],
  interval: string
): OhlcvCandle[] {
  if (candles.length < 2) return candles;
  const ivSec = intervalToSeconds(interval);
  if (ivSec >= 86400) return candles;

  const out = [...candles];
  const last = out[out.length - 1];
  const prev = out[out.length - 2];
  const lastBucket = Math.floor(last.time / ivSec) * ivSec;
  const prevBucket = Math.floor(prev.time / ivSec) * ivSec;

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

const lastMetalBasis = new Map<string, number>();

async function fetchYahooForexKlines(
  symbol: string,
  interval: string,
  limit: number,
  endTime?: number,
  rangeOverride?: string
): Promise<OhlcvCandle[]> {
  const { yInterval, yRange, bucketSeconds } = toYahooIntervalAndRange(interval);
  const ticker = encodeURIComponent(toYahooTicker(symbol));
  const response = await fetchYahooChart(
    `/${ticker}?interval=${yInterval}&range=${rangeOverride || yRange}`
  );
  const data = (await response.json()) as {
    chart?: {
      result?: {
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
  };

  const result = data.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0];
  if (!quote || timestamps.length === 0) return [];

  const raw: OhlcvCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    const t = timestamps[i];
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
    : normalizeForexIntradayTail(raw, interval);
  if (isGoldSymbol(symbol) && candles.length > 0 && !endTime) {
    const metal = getSpotMetalMeta(symbol);
    const base = metal?.fastForexBase ?? "XAU";
    const spot = await fetchFastForexSpot(base, "USD");
    let basis = lastMetalBasis.get(base) ?? null;
    if (spot !== null) {
      basis = spot - candles[candles.length - 1].close;
      lastMetalBasis.set(base, basis);
    }
    if (basis !== null && Number.isFinite(basis)) {
      candles = candles.map((c) => ({
        ...c,
        open: Number((c.open + basis).toFixed(2)),
        high: Number((c.high + basis).toFixed(2)),
        low: Number((c.low + basis).toFixed(2)),
        close: Number((c.close + basis).toFixed(2)),
      }));
    }
  }
  if (endTime) {
    candles = candles.filter((c) => c.time * 1000 < endTime);
  }
  return candles.slice(-limit);
}

async function fetchYahooForexTicker(symbol: string) {
  const ticker = encodeURIComponent(toYahooTicker(symbol));
  const response = await fetchYahooChart(`/${ticker}?interval=1d&range=5d`);
  const data = (await response.json()) as {
    chart?: {
      result?: {
        meta?: {
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          previousClose?: number;
          regularMarketDayHigh?: number;
          regularMarketDayLow?: number;
          regularMarketVolume?: number;
        };
        indicators?: {
          quote?: {
            high?: (number | null)[];
            low?: (number | null)[];
            close?: (number | null)[];
          }[];
        };
      }[];
    };
  };

  const result = data.chart?.result?.[0];
  const meta = result?.meta;
  const quote = result?.indicators?.quote?.[0];
  const closes = (quote?.close || []).filter((v): v is number => v != null && Number.isFinite(v));
  const highs = (quote?.high || []).filter((v): v is number => v != null && Number.isFinite(v));
  const lows = (quote?.low || []).filter((v): v is number => v != null && Number.isFinite(v));

  const yahooLast = meta?.regularMarketPrice ?? closes[closes.length - 1] ?? 0;
  const yahooPrevClose =
    meta?.previousClose ??
    (closes.length >= 2 ? closes[closes.length - 2] : meta?.chartPreviousClose) ??
    yahooLast;
  const metalMeta = getSpotMetalMeta(symbol);
  const spotMetal = metalMeta ? await fetchFastForexSpot(metalMeta.fastForexBase, "USD") : null;
  const basis = spotMetal !== null && yahooLast > 0 ? spotMetal - yahooLast : 0;
  const lastPrice = spotMetal !== null ? spotMetal : yahooLast;
  const prevClose = Number((yahooPrevClose + basis).toFixed(2));
  const priceChange = lastPrice - prevClose;
  const priceChangePercent = prevClose > 0 ? (priceChange / prevClose) * 100 : 0;

  return {
    symbol,
    lastPrice,
    priceChange,
    priceChangePercent,
    highPrice: Number(((meta?.regularMarketDayHigh ?? highs[highs.length - 1] ?? yahooLast) + basis).toFixed(2)),
    lowPrice: Number(((meta?.regularMarketDayLow ?? lows[lows.length - 1] ?? yahooLast) + basis).toFixed(2)),
    volume: meta?.regularMarketVolume ?? 0,
    quoteVolume: 0,
  };
}

async function fetchForexKlines(
  symbol: string,
  interval: string,
  limit: number,
  endTime?: number,
  rangeOverride?: string
): Promise<OhlcvCandle[]> {
  try {
    const candles = await fetchBiquoteKlines(symbol, interval, limit, endTime);
    if (candles.length > 0) return candles;
  } catch (err) {
    console.warn(`biquote.io unavailable for 5m (${symbol}), using Yahoo Finance:`, err instanceof Error ? err.message : err);
  }
  return fetchYahooForexKlines(symbol, interval, limit, endTime, rangeOverride);
}

async function fetchForexTicker(symbol: string) {
  try {
    return await fetchBiquoteTicker(symbol, symbol);
  } catch {
    return fetchYahooForexTicker(symbol);
  }
}

// ── Authentication & Role-Based Access Control ───────────────────────
app.post("/api/auth/login", rateLimiter(30), (req, res) => {
  const username = String(req.body?.username ?? "");
  const password = String(req.body?.password ?? "");
  if (!username.trim() || !password) {
    return res.status(400).json({ error: "Username and password are required." });
  }
  const result = AuthService.authenticate(username, password);
  if (!result) {
    return res.status(401).json({ error: "Invalid username or password." });
  }
  return res.json(result);
});

// Public Indian Stock Market endpoints (no API keys or authentication required)
app.use("/api/indian-market", rateLimiter(120), indianMarketRouter);

// Protect all other /api/* routes behind authentication
app.use("/api", (req: AuthenticatedRequest, res, next) => {
  const token = extractBearerToken(req);
  const user = AuthService.verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: "Authentication required." });
  }
  req.authUser = user;
  next();
});

app.use("/api/indicators", rateLimiter(120), liquidityHeatmapRouter);

app.get("/api/auth/me", (req: AuthenticatedRequest, res) => {
  return res.json({ user: req.authUser });
});

app.patch("/api/auth/profile", (req: AuthenticatedRequest, res) => {
  try {
    const displayName =
      req.body?.displayName !== undefined ? String(req.body.displayName) : undefined;
    const currentPassword =
      req.body?.currentPassword !== undefined ? String(req.body.currentPassword) : undefined;
    const newPassword =
      req.body?.newPassword !== undefined ? String(req.body.newPassword) : undefined;
    const user = AuthService.updateProfile(req.authUser!.id, {
      displayName,
      currentPassword,
      newPassword,
    });
    return res.json({ user });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update profile.";
    return res.status(400).json({ error: message });
  }
});

function requireSuperAdmin(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  if (!req.authUser || req.authUser.role !== "SUPER_ADMIN") {
    return res.status(403).json({
      error: "Forbidden: Only SUPER_ADMIN can manage users.",
    });
  }
  next();
}

app.get("/api/users", requireSuperAdmin, (_req, res) => {
  res.json({ users: AuthService.listUsers() });
});

app.post("/api/users", requireSuperAdmin, (req, res) => {
  try {
    const username = String(req.body?.username ?? "");
    const password = String(req.body?.password ?? "");
    const role = String(req.body?.role ?? "ADMIN") as UserRole;
    const user = AuthService.createUser({ username, password, role });
    return res.status(201).json({ user });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create user.";
    return res.status(400).json({ error: message });
  }
});

app.patch("/api/users/:id/password", requireSuperAdmin, (req, res) => {
  try {
    const targetId = String(req.params.id ?? "");
    const password = String(req.body?.password ?? "");
    AuthService.adminUpdatePassword(targetId, password);
    return res.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update password.";
    return res.status(400).json({ error: message });
  }
});

app.delete("/api/users/:id", requireSuperAdmin, (req: AuthenticatedRequest, res) => {
  try {
    const targetId = String(req.params.id ?? "");
    AuthService.deleteUser(targetId, req.authUser!.id);
    return res.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete user.";
    return res.status(400).json({ error: message });
  }
});

// ── Saved Pine Scripts (Creator + SUPER_ADMIN visibility only) ───────
app.get("/api/pine-scripts", (req: AuthenticatedRequest, res) => {
  return res.json({ scripts: PineScriptService.listForUser(req.authUser!) });
});

app.post("/api/pine-scripts", (req: AuthenticatedRequest, res) => {
  try {
    const id = req.body?.id ? String(req.body.id) : undefined;
    const name = String(req.body?.name ?? "");
    const code = String(req.body?.code ?? "");
    const script = PineScriptService.saveForUser(req.authUser!, { id, name, code });
    return res.status(201).json({ script });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save Pine Script.";
    const status = message.startsWith("Forbidden") ? 403 : 400;
    return res.status(status).json({ error: message });
  }
});

app.delete("/api/pine-scripts/:id", (req: AuthenticatedRequest, res) => {
  try {
    const scriptId = String(req.params.id ?? "");
    PineScriptService.deleteForUser(req.authUser!, scriptId);
    return res.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete Pine Script.";
    const status = message.startsWith("Forbidden") ? 403 : 400;
    return res.status(status).json({ error: message });
  }
});

// ── Per-User Workspace & Settings Sync (PostgreSQL) ──────────────────
app.get("/api/workspace", (req: AuthenticatedRequest, res) => {
  return res.json({ workspace: UserWorkspaceService.getForUser(req.authUser!.id) });
});

app.put("/api/workspace", (req: AuthenticatedRequest, res) => {
  try {
    const patch = req.body && typeof req.body === "object" ? req.body : {};
    const workspace = UserWorkspaceService.saveForUser(req.authUser!.id, patch);
    return res.json({ workspace });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save workspace.";
    return res.status(400).json({ error: message });
  }
});

// ── Active trading pairs (all currencies) ────────────────────────────
app.get("/api/symbols", async (_req, res) => {
  // 1. Try Binance endpoints
  for (const api of BINANCE_APIS) {
    try {
      const response = await fetchWithTimeout(`${api}/api/v3/exchangeInfo`, 3500);
      if (response.ok) {
        const data = (await response.json()) as {
          symbols: { symbol: string; baseAsset: string; quoteAsset: string; status: string }[];
        };
        const symbols = data.symbols
          .filter((s) => s.status === "TRADING")
          .map((s) => ({
            symbol: s.symbol,
            baseAsset: s.baseAsset,
            quoteAsset: s.quoteAsset,
          }));
        const seen = new Set(FOREX_PAIRS.map((p) => p.symbol));
        const merged = [
          ...FOREX_PAIRS,
          ...symbols.filter((s) => !seen.has(s.symbol)),
        ];
        return res.json(merged);
      }
    } catch {
      // Continue to next mirror/fallback
    }
  }

  // 2. Seamless Fallback: Bybit Spot
  try {
    const bybitRes = await fetchWithTimeout(`${BYBIT_API}/v5/market/instruments-info?category=spot`, 4000);
    if (bybitRes.ok) {
      const data = (await bybitRes.json()) as {
        result: { list: { symbol: string; baseCoin: string; quoteCoin: string; status: string }[] };
      };
      const symbols = data.result.list
        .filter((s) => s.status === "Trading")
        .map((s) => ({
          symbol: s.symbol,
          baseAsset: s.baseCoin,
          quoteAsset: s.quoteCoin,
        }));
      const seen = new Set(FOREX_PAIRS.map((p) => p.symbol));
      const merged = [
        ...FOREX_PAIRS,
        ...symbols.filter((s) => !seen.has(s.symbol)),
      ];
      return res.json(merged);
    }
  } catch (err) {
    console.error("Bybit symbols fallback error:", err);
  }

  res.json(FOREX_PAIRS);
});

// ── Historical candles (with volume + scroll-back via endTime) ───────
app.get("/api/klines", async (req, res) => {
  const symbol = cleanSymbol(req.query.symbol);
  const interval = cleanInterval(req.query.interval);
  const limit = Math.min(Math.max(Number(req.query.limit) || 300, 1), 1000);
  const endTime = req.query.endTime ? Number(req.query.endTime) : undefined;

  const cacheKey = `klines:${symbol}:${interval}:${limit}:${endTime ?? "live"}`;
  try {
    const candles = await cachedFetch(cacheKey, 10_000, async () => {
      if (isIndianSymbol(symbol)) {
        return getIndianKlines(symbol, interval, limit, endTime);
      }
      if (isGoldSymbol(symbol)) {
        return fetchSpotGoldKlines(symbol, interval, limit, endTime);
      }
      if (isForexSymbol(symbol)) {
        return fetchForexKlines(symbol, interval, limit, endTime);
      }

      const exchangeSymbol = toCryptoExchangeSymbol(symbol);

      // 1. Try Binance endpoints
      for (const api of BINANCE_APIS) {
        try {
          let url = `${api}/api/v3/klines?symbol=${exchangeSymbol}&interval=${interval}&limit=${limit}`;
          if (endTime) url += `&endTime=${endTime}`;

          const response = await fetchWithTimeout(url, 5500);
          if (response.ok) {
            const data = (await response.json()) as unknown[][];
            return data.map((k) => ({
              time: Math.floor(Number(k[0]) / 1000),
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
            }));
          }
        } catch {
          // Continue to next mirror/fallback
        }
      }

      // 2. Seamless Fallback: Bybit Spot Klines
      const bybitInt = toBybitInterval(interval);
      let bybitUrl = `${BYBIT_API}/v5/market/kline?category=spot&symbol=${exchangeSymbol}&interval=${bybitInt}&limit=${limit}`;
      if (endTime) bybitUrl += `&end=${endTime}`;

      const bybitRes = await fetchWithTimeout(bybitUrl, 8000);
      if (bybitRes.ok) {
        const data = (await bybitRes.json()) as {
          result: { list: string[][] };
        };
        if (data.result?.list && Array.isArray(data.result.list)) {
          return data.result.list
            .map((k) => ({
              time: Math.floor(Number(k[0]) / 1000),
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
            }))
            .reverse();
        }
      }

      throw new Error("Could not fetch candles from any provider");
    });
    return res.json(candles);
  } catch (err) {
    console.warn(`Klines error (${symbol} ${interval}):`, err instanceof Error ? err.message : err);
    return res.status(500).json({ error: "Could not fetch candles from any provider" });
  }
});

// ── 24-hour ticker for a single symbol ───────────────────────────────
app.get("/api/ticker24h", async (req, res) => {
  const symbol = req.query.symbol ? cleanSymbol(req.query.symbol) : null;
  if (!symbol) {
    return res.status(400).json({ error: "symbol query parameter is required" });
  }

  try {
    const ticker = await cachedFetch(`ticker:${symbol}`, 5_000, async () => {
      if (isIndianSymbol(symbol)) {
        return getIndianQuote(symbol);
      }
      if (isGoldSymbol(symbol)) {
        return fetchSpotGoldTicker(symbol);
      }
      if (isForexSymbol(symbol)) {
        return fetchForexTicker(symbol);
      }

      const exchangeSymbol = toCryptoExchangeSymbol(symbol);

      // 1. Try Binance endpoints
      for (const api of BINANCE_APIS) {
        try {
          const response = await fetchWithTimeout(`${api}/api/v3/ticker/24hr?symbol=${exchangeSymbol}`, 5000);
          if (response.ok) {
            const t = (await response.json()) as Record<string, string>;
            return {
              symbol,
              lastPrice: Number(t.lastPrice),
              priceChange: Number(t.priceChange),
              priceChangePercent: Number(t.priceChangePercent),
              highPrice: Number(t.highPrice),
              lowPrice: Number(t.lowPrice),
              volume: Number(t.volume),
              quoteVolume: Number(t.quoteVolume),
            };
          }
        } catch {
          // Continue to next mirror/fallback
        }
      }

      // 2. Seamless Fallback: Bybit Spot Tickers
      const bybitRes = await fetchWithTimeout(`${BYBIT_API}/v5/market/tickers?category=spot&symbol=${exchangeSymbol}`, 7000);
      if (bybitRes.ok) {
        const data = (await bybitRes.json()) as {
          result: {
            list: {
              symbol: string;
              lastPrice: string;
              prevPrice24h: string;
              price24hPcnt: string;
              highPrice24h: string;
              lowPrice24h: string;
              volume24h: string;
              turnover24h: string;
            }[];
          };
        };
        const t = data.result?.list?.[0];
        if (t) {
          const last = Number(t.lastPrice) || 0;
          const prev = Number(t.prevPrice24h) || last;
          const pcnt = Number(t.price24hPcnt) || 0;
          return {
            symbol,
            lastPrice: last,
            priceChange: last - prev,
            priceChangePercent: pcnt * 100,
            highPrice: Number(t.highPrice24h) || last,
            lowPrice: Number(t.lowPrice24h) || last,
            volume: Number(t.volume24h) || 0,
            quoteVolume: Number(t.turnover24h) || 0,
          };
        }
      }

      throw new Error(`Could not fetch ticker for ${symbol}`);
    });
    return res.json(ticker);
  } catch (err) {
    console.warn(`Ticker error (${symbol}):`, err instanceof Error ? err.message : err);
    return res.status(500).json({ error: `Could not fetch ticker for ${symbol}` });
  }
});

// ── Telegram Bot API Endpoints (Per-User Scoped) ────────────────────

// 1. Get Sanitized Telegram Configuration for current user
app.get("/api/telegram/config", (req: AuthenticatedRequest, res) => {
  try {
    const config = SignalNotificationService.getConfig(req.authUser!.id);
    res.json(config);
  } catch (err) {
    console.error("[Telegram] Error fetching config:", err);
    res.status(500).json({ error: "Failed to fetch Telegram config" });
  }
});

// 2. Update Telegram Configuration for current user
app.post("/api/telegram/config", rateLimiter(30), (req: AuthenticatedRequest, res) => {
  try {
    const { botName, botToken, chatId, enabled, buyEnabled, sellEnabled } = req.body;
    const updated = SignalNotificationService.updateConfig(req.authUser!.id, {
      botName,
      botToken,
      chatId,
      enabled,
      buyEnabled,
      sellEnabled,
    });
    res.json({ success: true, config: updated });
  } catch (err) {
    console.error("[Telegram] Error updating config:", err);
    res.status(500).json({ error: "Failed to update Telegram config" });
  }
});

// 3. Test Telegram Connection (Verify Bot Token)
app.post("/api/telegram/test-connection", rateLimiter(20), async (req: AuthenticatedRequest, res) => {
  try {
    const providedToken = req.body?.botToken;
    const tokenToUse =
      (providedToken && providedToken.trim()) ||
      SignalNotificationService.getRawBotToken(req.authUser!.id);

    if (!tokenToUse) {
      return res.status(400).json({
        ok: false,
        error: "No Telegram Bot Token provided or configured for this user",
      });
    }

    const botInfo = await TelegramService.testConnection(tokenToUse);
    res.json({
      ok: true,
      bot: {
        id: botInfo.id,
        firstName: botInfo.first_name,
        username: botInfo.username,
      },
      message: `Connected successfully to bot @${botInfo.username}`,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ ok: false, error: msg });
  }
});

// 4. Send Test Telegram Message
app.post("/api/telegram/test-message", rateLimiter(20), async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const { botToken, chatId } = req.body;
    const config = SignalNotificationService.getConfig(userId);

    const tokenToUse =
      (botToken && botToken.trim()) || SignalNotificationService.getRawBotToken(userId);
    const chatIdToUse = (chatId && chatId.trim()) || config.chatId;

    if (!tokenToUse) {
      return res.status(400).json({
        ok: false,
        error: "Telegram Bot Token is required",
      });
    }

    const chatIds = await SignalNotificationService.resolveAllSubscriberChatIds(
      userId,
      tokenToUse,
      chatIdToUse
    );
    if (chatIds.length === 0) {
      return res.status(400).json({
        ok: false,
        error: "Telegram Chat ID is required",
      });
    }

    const results = await Promise.allSettled(
      chatIds.map((id) => TelegramService.sendTestMessage(tokenToUse, id))
    );
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<{ success: boolean; messageId: number; message: string }> =>
        r.status === "fulfilled"
    );
    const sentCount = fulfilled.length;
    const failedCount = results.length - sentCount;
    if (sentCount === 0) {
      const firstErr = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
      const reason = firstErr?.reason instanceof Error ? firstErr.reason.message : String(firstErr?.reason || "Send failed");
      return res.status(400).json({ success: false, ok: false, error: reason });
    }
    res.json({
      success: true,
      ok: true,
      messageId: fulfilled[0].value.messageId,
      message: `Test message sent successfully to ${sentCount}/${chatIds.length} subscriber(s)${failedCount > 0 ? ` (${failedCount} failed)` : ""}.`,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ ok: false, error: msg });
  }
});

// 5. Auto-Detect Chat ID from recent bot messages
app.get("/api/telegram/detect-chat-id", rateLimiter(30), async (req: AuthenticatedRequest, res) => {
  try {
    const token =
      (req.query.token as string) ||
      SignalNotificationService.getRawBotToken(req.authUser!.id);
    if (!token) {
      return res.status(400).json({ error: "Bot token not configured for this user" });
    }
    const chats = await TelegramService.getRecentChats(token);
    res.json({ ok: true, chats });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ ok: false, error: msg });
  }
});

// 6. Ingest & Process Real-Time Signal (scoped to current user)
app.post("/api/telegram/signal", rateLimiter(120), async (req: AuthenticatedRequest, res) => {
  try {
    const {
      symbol,
      signalType,
      signalPrice,
      timeframe,
      candleTime,
      cryptoName,
      indicatorName,
      exchange,
      marketType,
    } = req.body;

    if (!symbol || !signalType || signalPrice === undefined || !candleTime) {
      return res.status(400).json({
        success: false,
        error: "Missing required signal parameters: symbol, signalType, signalPrice, candleTime",
      });
    }

    const cleanSignalType = String(signalType).toUpperCase().includes("BUY") ? "BUY" : "SELL";
    const cleanMarketType: "crypto" | "indian" | undefined =
      marketType === "indian" ? "indian" : marketType === "crypto" ? "crypto" : undefined;

    const result = await SignalNotificationService.processSignal(req.authUser!.id, {
      symbol: String(symbol),
      signalType: cleanSignalType,
      signalPrice: Number(signalPrice),
      timeframe: String(timeframe || "1H"),
      candleTime: Number(candleTime),
      cryptoName: cryptoName ? String(cryptoName) : undefined,
      indicatorName: indicatorName ? String(indicatorName) : undefined,
      exchange: exchange ? String(exchange) : undefined,
      marketType: cleanMarketType,
    });

    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Telegram Signal Error]:", msg);
    res.status(500).json({ success: false, error: msg });
  }
});

// 7. Get Notification History for current user
app.get("/api/telegram/history", (req: AuthenticatedRequest, res) => {
  try {
    const history = SignalNotificationService.getHistory(req.authUser!.id, 100);
    res.json(history);
  } catch (err) {
    console.error("[Telegram] Error fetching history:", err);
    res.status(500).json({ error: "Failed to fetch notification history" });
  }
});

// 8. Retry Failed Notification for current user
app.post("/api/telegram/retry/:id", rateLimiter(30), async (req: AuthenticatedRequest, res) => {
  try {
    const rawId = req.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : String(rawId);
    const result = await SignalNotificationService.retryNotification(req.authUser!.id, id);
    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ success: false, error: msg });
  }
});

// 9. Clear Notification History for current user
app.post("/api/telegram/history/clear", (req: AuthenticatedRequest, res) => {
  try {
    SignalNotificationService.clearHistory(req.authUser!.id);
    res.json({ success: true, message: "History cleared successfully" });
  } catch (err) {
    res.status(500).json({ error: "Failed to clear history" });
  }
});

// 10. Clear Deduplication Cache (Super Admin only)
app.post("/api/telegram/dedup/clear", requireSuperAdmin, (_req, res) => {
  try {
    SignalDeduplicationService.clear();
    res.json({ success: true, message: "Deduplication store cleared" });
  } catch (err) {
    res.status(500).json({ error: "Failed to clear deduplication cache" });
  }
});

// ── HTTP + WebSocket server ──────────────────────────────────────────
const server = http.createServer(app);

async function startServer() {
  try {
    await initPostgres();
    await AuthService.initFromPostgres();
    await PineScriptService.initFromPostgres();
    await UserWorkspaceService.initFromPostgres();
    await SignalNotificationService.initFromPostgres();
    await SignalDeduplicationService.initFromPostgres();
  } catch (err) {
    console.error("[Startup] Database initialization failed:", err);
  }

  server.listen(PORT, () => {
    console.log(`Backend running at http://localhost:${PORT}`);
  });
}

startServer();

const wss = new WebSocket.Server({ server });

wss.on("connection", (client: WebSocket, request: http.IncomingMessage) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const token = url.searchParams.get("token") || "";
  if (!AuthService.verifyToken(token)) {
    client.close(4001, "Unauthorized");
    return;
  }
  const symbol = cleanSymbol(url.searchParams.get("symbol"));
  const interval = cleanInterval(url.searchParams.get("interval"));

  let activeUpstream: WebSocket | null = null;
  let forexPollTimer: NodeJS.Timeout | null = null;
  let isClosed = false;

  // Indian Market & Forex / Gold pairs: poll live/latest price periodically
  if (isIndianSymbol(symbol) || isForexSymbol(symbol)) {
    let liveGoldCandle: OhlcvCandle | null = null;
    const intervalSec = intervalToSeconds(interval);

    const pushLatestForexCandle = async () => {
      if (isClosed || client.readyState !== WebSocket.OPEN) return;
      try {
        if (isIndianSymbol(symbol)) {
          const [candles, quote] = await Promise.all([
            getIndianKlines(symbol, interval, 2),
            getIndianQuote(symbol).catch(() => null),
          ]);
          const latest = candles[candles.length - 1];
          if (latest && client.readyState === WebSocket.OPEN) {
            const livePrice =
              quote && Number.isFinite(quote.lastPrice) ? quote.lastPrice : latest.close;
            client.send(
              JSON.stringify({
                ...latest,
                high: Math.max(latest.high, livePrice),
                low: Math.min(latest.low, livePrice),
                close: livePrice,
              })
            );
          }
          return;
        }
        if (isGoldSymbol(symbol)) {
          const candles = await fetchSpotGoldKlines(symbol, interval, 2);
          const latest = candles[candles.length - 1];
          if (latest) {
            // Keep the candle strictly on the same basis-adjusted series returned by
            // fetchSpotGoldKlines so we never mix raw GC=F futures with spot XAUUSD.
            liveGoldCandle = {
              ...latest,
              high: Math.max(latest.high, latest.close),
              low: Math.min(latest.low, latest.close),
            };
          }
          if (liveGoldCandle && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify(liveGoldCandle));
          }
          return;
        }
        const candles = await fetchForexKlines(symbol, interval, 2, undefined, "1d");
        const latest = candles[candles.length - 1];
        if (latest && client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify(latest));
        }
      } catch {
        /* ignore transient poll error */
      }
    };
    pushLatestForexCandle();
    forexPollTimer = setInterval(pushLatestForexCandle, 5000);

    client.on("close", () => {
      isClosed = true;
      if (forexPollTimer) {
        clearInterval(forexPollTimer);
        forexPollTimer = null;
      }
    });
    return;
  }

  const exchangeSymbol = toCryptoExchangeSymbol(symbol);

  // Helper to connect to Bybit WebSocket as robust fallback
  const connectBybit = () => {
    if (isClosed || client.readyState !== WebSocket.OPEN) return;
    try {
      const bybitWs = new WebSocket(BYBIT_WS);
      activeUpstream = bybitWs;
      const bybitInt = toBybitInterval(interval);

      bybitWs.on("open", () => {
        console.log(`Stream connected (Bybit): ${symbol} ${interval}`);
        bybitWs.send(
          JSON.stringify({
            op: "subscribe",
            args: [`kline.${bybitInt}.${exchangeSymbol}`],
          })
        );
      });

      bybitWs.on("message", (rawData: WebSocket.RawData) => {
        if (client.readyState !== WebSocket.OPEN) return;
        try {
          const msg = JSON.parse(rawData.toString());
          if (msg.data && Array.isArray(msg.data) && msg.data.length > 0) {
            const k = msg.data[0];
            client.send(
              JSON.stringify({
                time: Math.floor(Number(k.start) / 1000),
                open: Number(k.open),
                high: Number(k.high),
                low: Number(k.low),
                close: Number(k.close),
                volume: Number(k.volume),
              })
            );
          }
        } catch (error) {
          console.error("Bybit WS parse error:", error);
        }
      });

      bybitWs.on("error", (err: Error) => {
        console.error(`Bybit stream error (${symbol}):`, err.message);
      });
    } catch (err) {
      console.error("Bybit WS init error:", err);
    }
  };

  // 1. Try Binance WebSocket primary
  try {
    const binanceWs = new WebSocket(
      `wss://data-stream.binance.vision:9443/ws/${exchangeSymbol.toLowerCase()}@kline_${interval}`
    );
    activeUpstream = binanceWs;

    let hasReceivedMessage = false;
    const fallbackTimer = setTimeout(() => {
      if (!hasReceivedMessage && !isClosed) {
        console.log(`Binance stream unresponsive for ${symbol}, switching to Bybit fallback...`);
        try { binanceWs.close(); } catch { /* ignore */ }
        connectBybit();
      }
    }, 4000);

    binanceWs.on("open", () => {
      console.log(`Stream connected (Binance): ${symbol} ${interval}`);
    });

    binanceWs.on("message", (rawData: WebSocket.RawData) => {
      hasReceivedMessage = true;
      clearTimeout(fallbackTimer);
      if (client.readyState !== WebSocket.OPEN) return;

      try {
        const msg = JSON.parse(rawData.toString());
        const k = msg.k;
        if (!k) return;

        client.send(
          JSON.stringify({
            time: Math.floor(Number(k.t) / 1000),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume: Number(k.v),
          })
        );
      } catch (error) {
        console.error("Binance WS parse error:", error);
      }
    });

    binanceWs.on("error", (error: Error) => {
      clearTimeout(fallbackTimer);
      console.error(`Binance stream error (${symbol}):`, error.message, "- Switching to Bybit fallback");
      try { binanceWs.close(); } catch { /* ignore */ }
      connectBybit();
    });
  } catch {
    connectBybit();
  }

  client.on("close", () => {
    isClosed = true;
    if (
      activeUpstream &&
      (activeUpstream.readyState === WebSocket.OPEN ||
        activeUpstream.readyState === WebSocket.CONNECTING)
    ) {
      activeUpstream.close();
    }
  });
});
