import type { LiquidityMarketType, RawOrderBookSnapshot } from "./types";

const COINGLASS_BASE_URL = "https://open-api-v4.coinglass.com";

export function isCoinGlassConfigured(): boolean {
  return Boolean((process.env.COINGLASS_API_KEY || "").trim());
}

/**
 * Fetches historical order-book snapshots from CoinGlass API V4.
 * Endpoints (verified from CoinGlass API V4 docs):
 *  - Futures: GET /api/futures/orderbook/history
 *  - Spot:    GET /api/spot/orderbook/history
 * Auth header: CG-API-KEY
 * Request start_time / end_time are Unix milliseconds; response snapshot timestamp is Unix seconds.
 */
export async function fetchCoinGlassOrderBookHistory(params: {
  exchange: string;
  symbol: string;
  marketType: LiquidityMarketType;
  startTimeMs: number;
  endTimeMs: number;
  timeoutMs?: number;
}): Promise<RawOrderBookSnapshot[]> {
  const apiKey = (process.env.COINGLASS_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("COINGLASS_API_KEY is not configured in backend environment variables");
  }

  const endpoint =
    params.marketType === "spot"
      ? "/api/spot/orderbook/history"
      : "/api/futures/orderbook/history";

  const url = new URL(`${COINGLASS_BASE_URL}${endpoint}`);
  url.searchParams.set("exchange", params.exchange || "Binance");
  url.searchParams.set("symbol", params.symbol.toUpperCase());
  url.searchParams.set("start_time", String(Math.floor(params.startTimeMs)));
  url.searchParams.set("end_time", String(Math.floor(params.endTimeMs)));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 12_000);

  try {
    const res = await fetch(url.toString(), {
      method: "GET",
      headers: {
        "CG-API-KEY": apiKey,
        accept: "application/json",
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(
        `CoinGlass V4 HTTP ${res.status}: ${body.slice(0, 180) || res.statusText}`
      );
    }

    const payload = (await res.json()) as {
      code?: string | number;
      msg?: string;
      data?: unknown[];
    };

    if (payload.code !== undefined && String(payload.code) !== "0") {
      throw new Error(`CoinGlass V4 error (${payload.code}): ${payload.msg || "Request failed"}`);
    }

    if (!Array.isArray(payload.data)) {
      return [];
    }

    const snapshots: RawOrderBookSnapshot[] = [];
    for (const entry of payload.data) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const tsRaw = Number(entry[0]);
      if (!Number.isFinite(tsRaw) || tsRaw <= 0) continue;
      const timestamp = tsRaw > 1e12 ? Math.floor(tsRaw / 1000) : Math.floor(tsRaw);

      const parseLevels = (raw: unknown): [number, number][] => {
        if (!Array.isArray(raw)) return [];
        const out: [number, number][] = [];
        for (const pair of raw) {
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const p = Number(pair[0]);
          const q = Number(pair[1]);
          if (Number.isFinite(p) && Number.isFinite(q) && q > 0) {
            out.push([p, q]);
          }
        }
        return out;
      };

      snapshots.push({
        exchange: params.exchange || "Binance",
        symbol: params.symbol.toUpperCase(),
        marketType: params.marketType,
        timestamp,
        bids: parseLevels(entry[1]),
        asks: parseLevels(entry[2]),
        source: "coinglass_v4",
      });
    }

    return snapshots.sort((a, b) => a.timestamp - b.timestamp);
  } finally {
    clearTimeout(timer);
  }
}
