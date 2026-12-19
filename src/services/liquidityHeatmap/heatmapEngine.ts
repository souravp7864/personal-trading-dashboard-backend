import { getPool, isPostgresEnabled, runPgWrite } from "../../db/postgres";
import { fetchBinanceOrderBook } from "./binanceOrderBookProvider";
import {
  fetchCoinGlassOrderBookHistory,
  isCoinGlassConfigured,
} from "./coinglassProvider";
import {
  DEFAULT_LIQUIDITY_SETTINGS,
  type LiquidityHeatmapResponse,
  type LiquidityHeatmapSettings,
  type LiquidityLevel,
  type LiquidityMarketType,
  type LiquidityMovement,
  type LiquiditySnapshot,
  type LiquidityWall,
  type RawOrderBookSnapshot,
} from "./types";

const MAX_MEMORY_SNAPSHOTS_PER_KEY = 240;
const RETENTION_SECONDS = 7 * 24 * 3600; // 7 days
const CACHE_TTL_MS = 10_000;

interface CachedEntry {
  fetchedAt: number;
  response: LiquidityHeatmapResponse;
}

const memorySnapshots = new Map<string, LiquiditySnapshot[]>();
const responseCache = new Map<string, CachedEntry>();
const userSettingsMemory = new Map<string, LiquidityHeatmapSettings>();

function seriesKey(exchange: string, symbol: string, marketType: LiquidityMarketType): string {
  return `${exchange.toUpperCase()}:${symbol.toUpperCase()}:${marketType}`;
}

export function resolveAutoPriceStep(referencePrice: number): number {
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) return 10;
  if (referencePrice >= 20000) return 50;
  if (referencePrice >= 5000) return 20;
  if (referencePrice >= 1000) return 5;
  if (referencePrice >= 100) return 1;
  if (referencePrice >= 10) return 0.1;
  if (referencePrice >= 1) return 0.01;
  return 0.001;
}

export function bucketTimestamp(tsSec: number, timeframe: string): number {
  const tf = timeframe.toLowerCase().trim();
  let step = 300;
  if (tf === "1m") step = 60;
  else if (tf === "3m") step = 180;
  else if (tf === "5m") step = 300;
  else if (tf === "15m") step = 900;
  else if (tf === "30m") step = 1800;
  else if (tf === "1h") step = 3600;
  else if (tf === "2h") step = 7200;
  else if (tf === "4h") step = 14400;
  else if (tf === "6h") step = 21600;
  else if (tf === "12h") step = 43200;
  else if (tf === "1d") step = 86400;
  return Math.floor(tsSec / step) * step;
}

export function aggregateSnapshot(
  raw: RawOrderBookSnapshot,
  requestedPriceStep: number,
  timeframe: string,
  minThreshold = 0
): LiquiditySnapshot {
  const bestBid = raw.bids[0]?.[0] ?? 0;
  const bestAsk = raw.asks[0]?.[0] ?? 0;
  const midPrice =
    bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : bestBid || bestAsk || 1;
  const priceStep =
    requestedPriceStep > 0 ? requestedPriceStep : resolveAutoPriceStep(midPrice);

  const buckets = new Map<number, { bidQty: number; askQty: number }>();
  let totalBidQty = 0;
  let totalAskQty = 0;

  for (const [price, qty] of raw.bids) {
    if (!Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) continue;
    const bucket = Math.floor(price / priceStep) * priceStep;
    const rounded = Number(bucket.toFixed(6));
    const entry = buckets.get(rounded) || { bidQty: 0, askQty: 0 };
    entry.bidQty += qty;
    totalBidQty += qty;
    buckets.set(rounded, entry);
  }

  for (const [price, qty] of raw.asks) {
    if (!Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) continue;
    const bucket = Math.floor(price / priceStep) * priceStep;
    const rounded = Number(bucket.toFixed(6));
    const entry = buckets.get(rounded) || { bidQty: 0, askQty: 0 };
    entry.askQty += qty;
    totalAskQty += qty;
    buckets.set(rounded, entry);
  }

  const levels: LiquidityLevel[] = [];
  let maxLevelQty = 0;
  for (const [price, { bidQty, askQty }] of buckets.entries()) {
    const totalQty = bidQty + askQty;
    if (totalQty < minThreshold) continue;
    if (totalQty > maxLevelQty) maxLevelQty = totalQty;
    levels.push({
      price,
      bidQty: Number(bidQty.toFixed(4)),
      askQty: Number(askQty.toFixed(4)),
      totalQty: Number(totalQty.toFixed(4)),
      intensity: 0,
    });
  }

  levels.sort((a, b) => a.price - b.price);

  // Percentile-friendly normalization so walls pop cleanly
  const sortedQtys = levels.map((l) => l.totalQty).sort((a, b) => a - b);
  const p95 =
    sortedQtys.length > 0
      ? sortedQtys[Math.min(sortedQtys.length - 1, Math.floor(sortedQtys.length * 0.95))]
      : maxLevelQty;
  const denom = Math.max(p95 || maxLevelQty, 1e-9);

  for (const lvl of levels) {
    lvl.intensity = Math.min(1, Number((lvl.totalQty / denom).toFixed(4)));
  }

  return {
    timestamp: bucketTimestamp(raw.timestamp, timeframe),
    priceStep,
    totalBidQty: Number(totalBidQty.toFixed(4)),
    totalAskQty: Number(totalAskQty.toFixed(4)),
    maxLevelQty: Number(maxLevelQty.toFixed(4)),
    source: raw.source,
    levels,
  };
}

function detectWalls(snapshots: LiquiditySnapshot[]): LiquidityWall[] {
  const latest = snapshots[snapshots.length - 1];
  if (!latest || latest.levels.length === 0) return [];
  return latest.levels
    .filter((l) => l.intensity >= 0.72)
    .sort((a, b) => b.totalQty - a.totalQty)
    .slice(0, 12)
    .map((l) => {
      const side: "bid" | "ask" = l.bidQty >= l.askQty ? "bid" : "ask";
      return {
        price: l.price,
        side,
        quantity: Number((side === "bid" ? l.bidQty : l.askQty).toFixed(4)),
        intensity: l.intensity,
        timestamp: latest.timestamp,
        zoneType: side === "bid" ? "support" : "resistance",
      };
    });
}

function detectMovements(snapshots: LiquiditySnapshot[]): LiquidityMovement[] {
  if (snapshots.length < 2) return [];
  const prev = snapshots[snapshots.length - 2];
  const curr = snapshots[snapshots.length - 1];
  const prevMap = new Map<number, LiquidityLevel>();
  prev.levels.forEach((l) => prevMap.set(l.price, l));
  const currMap = new Map<number, LiquidityLevel>();
  curr.levels.forEach((l) => currMap.set(l.price, l));

  const allPrices = new Set<number>([...prevMap.keys(), ...currMap.keys()]);
  const moves: LiquidityMovement[] = [];
  for (const price of allPrices) {
    const p = prevMap.get(price);
    const c = currMap.get(price);
    const prevQty = p?.totalQty ?? 0;
    const currQty = c?.totalQty ?? 0;
    const delta = currQty - prevQty;
    if (Math.abs(delta) < 1e-6) continue;
    if (Math.max(prevQty, currQty) === 0) continue;
    const side: "bid" | "ask" =
      (c ? c.bidQty >= c.askQty : (p?.bidQty ?? 0) >= (p?.askQty ?? 0))
        ? "bid"
        : "ask";
    let changeType: LiquidityMovement["changeType"] = "increased";
    if (prevQty === 0) changeType = "added";
    else if (currQty === 0) changeType = "removed";
    else if (delta < 0) changeType = "decreased";

    moves.push({
      price,
      side,
      previousQty: Number(prevQty.toFixed(4)),
      currentQty: Number(currQty.toFixed(4)),
      deltaQty: Number(delta.toFixed(4)),
      changeType,
      timestamp: curr.timestamp,
    });
  }

  return moves
    .sort((a, b) => Math.abs(b.deltaQty) - Math.abs(a.deltaQty))
    .slice(0, 15);
}

function storeMemorySnapshot(key: string, snap: LiquiditySnapshot): void {
  const list = memorySnapshots.get(key) || [];
  const idx = list.findIndex(
    (s) => s.timestamp === snap.timestamp && s.priceStep === snap.priceStep
  );
  if (idx >= 0) {
    list[idx] = snap;
  } else {
    list.push(snap);
    list.sort((a, b) => a.timestamp - b.timestamp);
    if (list.length > MAX_MEMORY_SNAPSHOTS_PER_KEY) {
      list.splice(0, list.length - MAX_MEMORY_SNAPSHOTS_PER_KEY);
    }
  }
  memorySnapshots.set(key, list);
}

function persistSnapshotToPostgres(
  exchange: string,
  symbol: string,
  marketType: LiquidityMarketType,
  snap: LiquiditySnapshot
): void {
  const compactLevels = snap.levels.map((l) => [l.price, l.bidQty, l.askQty]);
  runPgWrite("upsertLiquiditySnapshot", (p) =>
    p.query(
      `INSERT INTO liquidity_heatmap_snapshots
        (exchange, symbol, market_type, snapshot_time, price_step, levels_json, total_bid_qty, total_ask_qty, source)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
       ON CONFLICT (exchange, symbol, market_type, snapshot_time, price_step)
       DO UPDATE SET
         levels_json = EXCLUDED.levels_json,
         total_bid_qty = EXCLUDED.total_bid_qty,
         total_ask_qty = EXCLUDED.total_ask_qty,
         source = EXCLUDED.source`,
      [
        exchange.toUpperCase(),
        symbol.toUpperCase(),
        marketType,
        snap.timestamp,
        snap.priceStep,
        JSON.stringify(compactLevels),
        snap.totalBidQty,
        snap.totalAskQty,
        snap.source,
      ]
    )
  );
  // Periodically prune snapshots older than 7 days
  if (Math.random() < 0.05) {
    const cutoff = Math.floor(Date.now() / 1000) - RETENTION_SECONDS;
    runPgWrite("pruneLiquiditySnapshots", (p) =>
      p.query(
        `DELETE FROM liquidity_heatmap_snapshots WHERE snapshot_time < $1`,
        [cutoff]
      )
    );
  }
}

async function loadSnapshotsFromPostgres(
  exchange: string,
  symbol: string,
  marketType: LiquidityMarketType,
  minTimestampSec: number
): Promise<LiquiditySnapshot[]> {
  const pool = getPool();
  if (!isPostgresEnabled() || !pool) return [];
  try {
    const res = await pool.query<{
      snapshot_time: string | number;
      price_step: number;
      levels_json: [number, number, number][];
      total_bid_qty: number;
      total_ask_qty: number;
      source: "coinglass_v4" | "binance_depth";
    }>(
      `SELECT snapshot_time, price_step, levels_json, total_bid_qty, total_ask_qty, source
       FROM liquidity_heatmap_snapshots
       WHERE exchange = $1 AND symbol = $2 AND market_type = $3 AND snapshot_time >= $4
       ORDER BY snapshot_time ASC
       LIMIT 240`,
      [exchange.toUpperCase(), symbol.toUpperCase(), marketType, minTimestampSec]
    );
    return res.rows.map((row) => {
      const levelsRaw = Array.isArray(row.levels_json) ? row.levels_json : [];
      let maxLevelQty = 0;
      const levels: LiquidityLevel[] = levelsRaw.map(([price, bidQty, askQty]) => {
        const totalQty = bidQty + askQty;
        if (totalQty > maxLevelQty) maxLevelQty = totalQty;
        return {
          price: Number(price),
          bidQty: Number(bidQty),
          askQty: Number(askQty),
          totalQty: Number(totalQty.toFixed(4)),
          intensity: 0,
        };
      });
      const sorted = levels.map((l) => l.totalQty).sort((a, b) => a - b);
      const p95 =
        sorted.length > 0
          ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
          : maxLevelQty;
      const denom = Math.max(p95 || maxLevelQty, 1e-9);
      for (const l of levels) {
        l.intensity = Math.min(1, Number((l.totalQty / denom).toFixed(4)));
      }
      return {
        timestamp: Number(row.snapshot_time),
        priceStep: Number(row.price_step),
        totalBidQty: Number(row.total_bid_qty),
        totalAskQty: Number(row.total_ask_qty),
        maxLevelQty: Number(maxLevelQty.toFixed(4)),
        source: row.source || "binance_depth",
        levels,
      };
    });
  } catch (err) {
    console.warn("[LiquidityHeatmap] Postgres read error:", err);
    return [];
  }
}

export async function getLiquidityHeatmap(params: {
  exchange?: string;
  symbol?: string;
  marketType?: LiquidityMarketType;
  timeframe?: string;
  lookbackHours?: number;
  priceStep?: number;
  minThreshold?: number;
}): Promise<LiquidityHeatmapResponse> {
  const exchange = (params.exchange || "Binance").trim() || "Binance";
  const symbol = (params.symbol || "BTCUSDT").toUpperCase().trim() || "BTCUSDT";
  const marketType: LiquidityMarketType = params.marketType === "spot" ? "spot" : "futures";
  const timeframe = (params.timeframe || "1h").trim();
  const lookbackHours = Math.min(Math.max(Number(params.lookbackHours) || 24, 1), 168);
  const requestedStep = Math.max(0, Number(params.priceStep) || 0);
  const minThreshold = Math.max(0, Number(params.minThreshold) || 0);

  const cacheKey = `${exchange}:${symbol}:${marketType}:${timeframe}:${lookbackHours}:${requestedStep}:${minThreshold}`;
  const cached = responseCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.response;
  }

  const coinglassConfigured = isCoinGlassConfigured();
  const nowMs = Date.now();
  const startTimeMs = nowMs - lookbackHours * 3600 * 1000;
  const minTsSec = Math.floor(startTimeMs / 1000);
  const key = seriesKey(exchange, symbol, marketType);

  let activeSource: "coinglass_v4" | "binance_depth" = "binance_depth";
  let note =
    "Using live Binance public order-book depth. Historical heatmap columns accumulate automatically over time. Add COINGLASS_API_KEY in backend/.env for deep CoinGlass V4 historical order-book backfill.";
  let currentPrice: number | null = null;
  let snapshots: LiquiditySnapshot[] = [];

  if (coinglassConfigured) {
    try {
      const rawHistory = await fetchCoinGlassOrderBookHistory({
        exchange,
        symbol,
        marketType,
        startTimeMs,
        endTimeMs: nowMs,
      });
      if (rawHistory.length > 0) {
        activeSource = "coinglass_v4";
        note = "Using CoinGlass API V4 historical order-book liquidity data.";
        const lastRaw = rawHistory[rawHistory.length - 1];
        const b = lastRaw.bids[0]?.[0] ?? 0;
        const a = lastRaw.asks[0]?.[0] ?? 0;
        currentPrice = b && a ? (b + a) / 2 : b || a || null;

        snapshots = rawHistory.map((raw) => {
          const snap = aggregateSnapshot(raw, requestedStep, timeframe, minThreshold);
          storeMemorySnapshot(key, snap);
          persistSnapshotToPostgres(exchange, symbol, marketType, snap);
          return snap;
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      note = `CoinGlass V4 unavailable (${msg}). Showing live Binance resting order-book depth.`;
      console.warn("[LiquidityHeatmap] CoinGlass fallback:", msg);
    }
  }

  if (snapshots.length === 0) {
    try {
      const liveRaw = await fetchBinanceOrderBook({
        symbol,
        marketType,
        limit: 1000,
      });
      const b = liveRaw.bids[0]?.[0] ?? 0;
      const a = liveRaw.asks[0]?.[0] ?? 0;
      currentPrice = b && a ? (b + a) / 2 : b || a || null;

      const liveSnap = aggregateSnapshot(liveRaw, requestedStep, timeframe, minThreshold);
      storeMemorySnapshot(key, liveSnap);
      persistSnapshotToPostgres(exchange, symbol, marketType, liveSnap);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      note = `Live order-book fetch failed (${msg}). Showing previously cached snapshots if available.`;
      console.warn("[LiquidityHeatmap] Binance depth error:", msg);
    }

    const pgSnaps = await loadSnapshotsFromPostgres(exchange, symbol, marketType, minTsSec);
    const memSnaps = (memorySnapshots.get(key) || []).filter((s) => s.timestamp >= minTsSec);
    const mergedMap = new Map<number, LiquiditySnapshot>();
    for (const s of pgSnaps) mergedMap.set(s.timestamp, s);
    for (const s of memSnaps) mergedMap.set(s.timestamp, s);
    snapshots = Array.from(mergedMap.values()).sort((a, b) => a.timestamp - b.timestamp);
  }

  const effectiveStep =
    requestedStep > 0
      ? requestedStep
      : snapshots[snapshots.length - 1]?.priceStep ?? resolveAutoPriceStep(currentPrice || 100);
  const maxCellQty = snapshots.reduce(
    (max, s) => Math.max(max, s.maxLevelQty),
    0
  );

  const response: LiquidityHeatmapResponse = {
    exchange,
    symbol,
    marketType,
    timeframe,
    priceStep: effectiveStep,
    source: activeSource,
    providerStatus: {
      coinglassConfigured,
      activeSource,
      note,
    },
    currentPrice,
    updatedAt: new Date().toISOString(),
    snapshots,
    walls: detectWalls(snapshots),
    movements: detectMovements(snapshots),
    maxCellQty: Number(maxCellQty.toFixed(4)),
  };

  responseCache.set(cacheKey, { fetchedAt: Date.now(), response });
  return response;
}

export async function getUserLiquiditySettings(
  userId: string
): Promise<LiquidityHeatmapSettings> {
  const mem = userSettingsMemory.get(userId);
  if (mem) return mem;
  const pool = getPool();
  if (isPostgresEnabled() && pool) {
    try {
      const res = await pool.query<{ value: string }>(
        `SELECT value FROM app_settings WHERE key = $1`,
        [`liq_heatmap_settings_${userId}`]
      );
      if (res.rows[0]?.value) {
        const parsed = JSON.parse(res.rows[0].value) as Partial<LiquidityHeatmapSettings>;
        const merged = { ...DEFAULT_LIQUIDITY_SETTINGS, ...parsed };
        userSettingsMemory.set(userId, merged);
        return merged;
      }
    } catch {
      /* fallback to default */
    }
  }
  return { ...DEFAULT_LIQUIDITY_SETTINGS };
}

export function saveUserLiquiditySettings(
  userId: string,
  patch: Partial<LiquidityHeatmapSettings>
): LiquidityHeatmapSettings {
  const current = userSettingsMemory.get(userId) || { ...DEFAULT_LIQUIDITY_SETTINGS };
  const updated: LiquidityHeatmapSettings = {
    ...current,
    ...patch,
    intensity: Math.min(3, Math.max(0.5, Number(patch.intensity ?? current.intensity) || 1.2)),
    opacity: Math.min(1, Math.max(0.1, Number(patch.opacity ?? current.opacity) || 0.72)),
    lookbackHours: Math.min(
      168,
      Math.max(1, Number(patch.lookbackHours ?? current.lookbackHours) || 24)
    ),
    minThreshold: Math.max(0, Number(patch.minThreshold ?? current.minThreshold) || 0),
    priceStep: Math.max(0, Number(patch.priceStep ?? current.priceStep) || 0),
    alertThreshold: Math.max(0, Number(patch.alertThreshold ?? current.alertThreshold) || 0),
  };
  userSettingsMemory.set(userId, updated);
  runPgWrite("saveLiquiditySettings", (p) =>
    p.query(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [`liq_heatmap_settings_${userId}`, JSON.stringify(updated)]
    )
  );
  return updated;
}
