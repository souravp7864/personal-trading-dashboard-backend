import type { IndianCandle, IndianQuote } from "./yahooFinance";

/**
 * Optional public TejHQ adapter (no API key).
 * Probed with a short timeout and cooldown so unreachable/gated endpoints
 * fail gracefully without slowing down primary market data delivery.
 */
let lastUnavailableAt = 0;
const COOLDOWN_MS = 5 * 60_000;

export async function fetchTejHqKlines(
  _symbol: string,
  _interval: string
): Promise<IndianCandle[] | null> {
  if (Date.now() - lastUnavailableAt < COOLDOWN_MS) {
    return null;
  }
  try {
    const res = await fetch(
      `https://api.tejhq.com/public/klines?symbol=${encodeURIComponent(_symbol)}&interval=${encodeURIComponent(_interval)}`,
      { signal: AbortSignal.timeout(2500) }
    );
    if (!res.ok) {
      lastUnavailableAt = Date.now();
      return null;
    }
    const data = (await res.json()) as { candles?: IndianCandle[] };
    if (Array.isArray(data?.candles) && data.candles.length > 0) {
      return data.candles;
    }
    lastUnavailableAt = Date.now();
    return null;
  } catch {
    lastUnavailableAt = Date.now();
    return null;
  }
}

export async function fetchTejHqQuote(_symbol: string): Promise<IndianQuote | null> {
  if (Date.now() - lastUnavailableAt < COOLDOWN_MS) {
    return null;
  }
  try {
    const res = await fetch(
      `https://api.tejhq.com/public/quote?symbol=${encodeURIComponent(_symbol)}`,
      { signal: AbortSignal.timeout(2500) }
    );
    if (!res.ok) {
      lastUnavailableAt = Date.now();
      return null;
    }
    return null;
  } catch {
    lastUnavailableAt = Date.now();
    return null;
  }
}
