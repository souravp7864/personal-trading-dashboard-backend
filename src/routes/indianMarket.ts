import { Router } from "express";
import {
  normalizeIndianSymbol,
  searchIndianSymbols,
} from "../services/indianMarket/symbolService";
import {
  getIndianBatchQuotes,
  getIndianKlines,
  getIndianQuote,
} from "../services/indianMarket/marketDataService";

const router = Router();

router.get("/symbols", async (req, res) => {
  try {
    const q = String(req.query.q ?? "");
    const exRaw = String(req.query.exchange ?? "ALL").toUpperCase();
    const exchange =
      exRaw === "NSE" || exRaw === "BSE" || exRaw === "FUTURES" ? exRaw : "ALL";
    const symbols = await searchIndianSymbols(q, exchange);
    return res.json(symbols);
  } catch (err) {
    console.warn("Indian symbols error:", err);
    return res.status(500).json({ error: "Failed to load Indian market symbols" });
  }
});

router.get("/klines", async (req, res) => {
  try {
    const exchange = String(req.query.exchange ?? "NSE").toUpperCase() === "BSE" ? "BSE" : "NSE";
    const symbol = normalizeIndianSymbol(String(req.query.symbol ?? "RELIANCE.NS"), exchange);
    const interval = String(req.query.interval ?? "5m");
    const limit = Math.min(Math.max(Number(req.query.limit) || 300, 1), 1000);
    const endTime = req.query.endTime ? Number(req.query.endTime) : undefined;

    const candles = await getIndianKlines(symbol, interval, limit, endTime);
    return res.json(candles);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch Indian market candles";
    return res.status(502).json({ error: msg });
  }
});

router.get("/quote", async (req, res) => {
  try {
    const exchange = String(req.query.exchange ?? "NSE").toUpperCase() === "BSE" ? "BSE" : "NSE";
    const symbol = normalizeIndianSymbol(String(req.query.symbol ?? "RELIANCE.NS"), exchange);
    const quote = await getIndianQuote(symbol);
    return res.json(quote);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch Indian market quote";
    return res.status(502).json({ error: msg });
  }
});

router.get("/quotes", async (req, res) => {
  try {
    const raw = String(req.query.symbols ?? "^NSEI,^NSEBANK,RELIANCE.NS,TCS.NS,INFY.NS");
    const symbols = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 30);
    const quotes = await getIndianBatchQuotes(symbols);
    return res.json(quotes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch batch quotes";
    return res.status(502).json({ error: msg });
  }
});

export default router;
