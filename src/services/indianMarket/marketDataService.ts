import {
  fetchYahooIndianKlines,
  fetchYahooIndianQuote,
  type IndianCandle,
  type IndianQuote,
} from "./yahooFinance";
import { fetchTejHqKlines, fetchTejHqQuote } from "./tejhq";

interface CacheEntry<T> {
  data: T;
  ts: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

async function withCacheAndDedup<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>
): Promise<T> {
  const now = Date.now();
  const cached = cache.get(key) as CacheEntry<T> | undefined;
  if (cached && now - cached.ts < ttlMs) {
    return cached.data;
  }

  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;

  const task = fetcher()
    .then((data) => {
      cache.set(key, { data, ts: Date.now() });
      return data;
    })
    .catch((err) => {
      if (cached) {
        return cached.data;
      }
      throw err;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, task);
  return task;
}

export async function getIndianKlines(
  symbol: string,
  interval: string,
  limit = 300,
  endTime?: number
): Promise<IndianCandle[]> {
  const key = `ind:klines:${symbol}:${interval}:${limit}:${endTime ?? "live"}`;
  return withCacheAndDedup(key, 3_000, async () => {
    try {
      const candles = await fetchYahooIndianKlines(symbol, interval, limit, endTime);
      if (candles.length > 0 || endTime !== undefined) return candles;
    } catch (err) {
      const fallback = await fetchTejHqKlines(symbol, interval);
      if (fallback && fallback.length > 0) {
        return fallback.slice(-limit);
      }
      throw err;
    }
    const fallback = await fetchTejHqKlines(symbol, interval);
    if (fallback && fallback.length > 0) {
      return fallback.slice(-limit);
    }
    if (endTime !== undefined) return [];
    throw new Error(`No candle data available for ${symbol}`);
  });
}

export async function getIndianQuote(symbol: string): Promise<IndianQuote> {
  const key = `ind:quote:${symbol}`;
  return withCacheAndDedup(key, 3_000, async () => {
    try {
      return await fetchYahooIndianQuote(symbol);
    } catch (err) {
      const fallback = await fetchTejHqQuote(symbol);
      if (fallback) return fallback;
      throw err;
    }
  });
}

export async function getIndianBatchQuotes(
  symbols: string[]
): Promise<Record<string, IndianQuote>> {
  const results: Record<string, IndianQuote> = {};
  await Promise.allSettled(
    symbols.map(async (sym) => {
      const q = await getIndianQuote(sym);
      results[sym] = q;
    })
  );
  return results;
}
