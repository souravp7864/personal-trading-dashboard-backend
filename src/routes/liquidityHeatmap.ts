import { Router, type Request } from "express";
import {
  getLiquidityHeatmap,
  getUserLiquiditySettings,
  saveUserLiquiditySettings,
} from "../services/liquidityHeatmap/heatmapEngine";
import type { LiquidityMarketType } from "../services/liquidityHeatmap/types";

interface AuthenticatedRequest extends Request {
  authUser?: { id: string; username: string; role: string };
}

const router = Router();

function parseMarketType(raw: unknown): LiquidityMarketType {
  return String(raw || "futures").toLowerCase() === "spot" ? "spot" : "futures";
}

router.get("/liquidity-heatmap", async (req, res) => {
  try {
    const data = await getLiquidityHeatmap({
      exchange: String(req.query.exchange ?? "Binance"),
      symbol: String(req.query.symbol ?? "BTCUSDT"),
      marketType: parseMarketType(req.query.marketType),
      timeframe: String(req.query.interval ?? req.query.timeframe ?? "1h"),
      lookbackHours: req.query.lookbackHours ? Number(req.query.lookbackHours) : 24,
      priceStep: req.query.priceStep ? Number(req.query.priceStep) : 0,
      minThreshold: req.query.minThreshold ? Number(req.query.minThreshold) : 0,
    });
    return res.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load liquidity heatmap";
    return res.status(502).json({ error: msg });
  }
});

router.get("/liquidity-heatmap/history", async (req, res) => {
  try {
    const data = await getLiquidityHeatmap({
      exchange: String(req.query.exchange ?? "Binance"),
      symbol: String(req.query.symbol ?? "BTCUSDT"),
      marketType: parseMarketType(req.query.marketType),
      timeframe: String(req.query.interval ?? req.query.timeframe ?? "1h"),
      lookbackHours: req.query.lookbackHours ? Number(req.query.lookbackHours) : 48,
      priceStep: req.query.priceStep ? Number(req.query.priceStep) : 0,
      minThreshold: req.query.minThreshold ? Number(req.query.minThreshold) : 0,
    });
    return res.json({
      exchange: data.exchange,
      symbol: data.symbol,
      marketType: data.marketType,
      source: data.source,
      snapshots: data.snapshots,
      walls: data.walls,
      movements: data.movements,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load heatmap history";
    return res.status(502).json({ error: msg });
  }
});

router.get("/liquidity-heatmap/settings", async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser?.id || "default";
    const settings = await getUserLiquiditySettings(userId);
    return res.json(settings);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load heatmap settings";
    return res.status(500).json({ error: msg });
  }
});

router.put("/liquidity-heatmap/settings", (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser?.id || "default";
    const updated = saveUserLiquiditySettings(userId, req.body || {});
    return res.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to save heatmap settings";
    return res.status(400).json({ error: msg });
  }
});

export default router;
