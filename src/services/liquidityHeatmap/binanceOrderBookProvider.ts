import type { LiquidityMarketType, RawOrderBookSnapshot } from "./types";

interface DepthCandidate {
  name: string;
  url: string;
  parse: (data: unknown) => {
    bids: [number, number][];
    asks: [number, number][];
    timestamp: number;
  };
}

function parseTupleRows(rows: unknown): [number, number][] {
  if (!Array.isArray(rows)) return [];
  const out: [number, number][] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const p = Number(row[0]);
    const q = Number(row[1]);
    if (Number.isFinite(p) && Number.isFinite(q) && q > 0) {
      out.push([p, q]);
    }
  }
  return out;
}

function toOkxInstId(symbol: string, marketType: LiquidityMarketType): string {
  const s = symbol.toUpperCase().trim();
  const quotes = ["USDT", "USDC", "USD"];
  for (const q of quotes) {
    if (s.endsWith(q) && s.length > q.length) {
      const base = s.slice(0, -q.length);
      return marketType === "spot" ? `${base}-${q}` : `${base}-${q}-SWAP`;
    }
  }
  return marketType === "spot" ? `${s}-USDT` : `${s}-USDT-SWAP`;
}

function buildCandidates(
  symbol: string,
  marketType: LiquidityMarketType,
  limit: number
): DepthCandidate[] {
  const encSym = encodeURIComponent(symbol);
  const clampedLimit = Math.min(Math.max(limit, 100), 500);
  const okxInst = encodeURIComponent(toOkxInstId(symbol, marketType));
  const bybitCat = marketType === "spot" ? "spot" : "linear";

  const binanceParser = (data: unknown) => {
    const d = data as { bids?: unknown; asks?: unknown; E?: number };
    return {
      bids: parseTupleRows(d?.bids),
      asks: parseTupleRows(d?.asks),
      timestamp: d?.E ? Math.floor(d.E / 1000) : Math.floor(Date.now() / 1000),
    };
  };

  const candidates: DepthCandidate[] = [];
  if (marketType === "futures") {
    candidates.push({
      name: "Binance Futures",
      url: `https://fapi.binance.com/fapi/v1/depth?symbol=${encSym}&limit=${clampedLimit}`,
      parse: binanceParser,
    });
  }
  candidates.push(
    {
      name: "Binance Vision",
      url: `https://data-api.binance.vision/api/v3/depth?symbol=${encSym}&limit=${clampedLimit}`,
      parse: binanceParser,
    },
    {
      name: "Binance Spot",
      url: `https://api.binance.com/api/v3/depth?symbol=${encSym}&limit=${clampedLimit}`,
      parse: binanceParser,
    },
    {
      name: `Bybit ${bybitCat}`,
      url: `https://api.bybit.com/v5/market/orderbook?category=${bybitCat}&symbol=${encSym}&limit=200`,
      parse: (data: unknown) => {
        const d = data as { result?: { b?: unknown; a?: unknown; ts?: number } };
        const tsMs = Number(d?.result?.ts);
        return {
          bids: parseTupleRows(d?.result?.b),
          asks: parseTupleRows(d?.result?.a),
          timestamp: Number.isFinite(tsMs) && tsMs > 0 ? Math.floor(tsMs / 1000) : Math.floor(Date.now() / 1000),
        };
      },
    },
    {
      name: "OKX",
      url: `https://www.okx.com/api/v5/market/books?instId=${okxInst}&sz=400`,
      parse: (data: unknown) => {
        const d = data as { data?: { bids?: unknown; asks?: unknown; ts?: string }[] };
        const first = Array.isArray(d?.data) ? d.data[0] : undefined;
        const tsMs = Number(first?.ts);
        return {
          bids: parseTupleRows(first?.bids),
          asks: parseTupleRows(first?.asks),
          timestamp: Number.isFinite(tsMs) && tsMs > 0 ? Math.floor(tsMs / 1000) : Math.floor(Date.now() / 1000),
        };
      },
    }
  );

  return candidates;
}

/**
 * Fetches genuine resting limit-order book depth from public exchange APIs.
 * Tries Binance Futures -> Binance Vision -> Binance Spot -> Bybit -> OKX
 * so regional/ISP timeouts or aborts on a single endpoint don't break the heatmap.
 * Does NOT fabricate historical data or executed trades.
 */
export async function fetchBinanceOrderBook(params: {
  symbol: string;
  marketType: LiquidityMarketType;
  limit?: number;
  timeoutMs?: number;
}): Promise<RawOrderBookSnapshot> {
  const symbol = params.symbol.toUpperCase().trim();
  const limit = params.limit ?? 500;
  const timeoutMs = params.timeoutMs ?? 6_000;
  const candidates = buildCandidates(symbol, params.marketType, limit);

  const attempt = async (c: DepthCandidate): Promise<RawOrderBookSnapshot> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(c.url, {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": "personal-trading-dashboard/1.0",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`${c.name}: HTTP ${res.status}`);
      }
      const json = await res.json();
      const parsed = c.parse(json);
      if (parsed.bids.length === 0 && parsed.asks.length === 0) {
        throw new Error(`${c.name}: empty depth`);
      }
      return {
        exchange: c.name,
        symbol,
        marketType: params.marketType,
        timestamp: parsed.timestamp,
        bids: parsed.bids,
        asks: parsed.asks,
        source: "binance_depth",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${c.name}: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await Promise.any(candidates.map(attempt));
  } catch (agg) {
    const errs =
      agg instanceof AggregateError
        ? agg.errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; ")
        : String(agg);
    throw new Error(`All public order-book sources failed (${errs})`);
  }
}
