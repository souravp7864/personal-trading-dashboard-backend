/**
 * Signal Deduplication Service
 * Provides persistent server-side deduplication for real-time crypto signals.
 *
 * Deterministic key format:
 *   [EXCHANGE]:[SYMBOL]:[TIMEFRAME]:[INDICATOR_ID]:[SIGNAL_TYPE]:[CANDLE_TIMESTAMP]
 *
 * Ensures that if the same signal on the same candle is processed multiple times
 * (e.g. across chart refreshes, indicator recalculations, or websocket ticks),
 * only ONE Telegram message is ever dispatched.
 *
 * A new signal on a later candle (even of the same type) generates a distinct key
 * and is properly delivered.
 */

import fs from "fs";
import path from "path";
import { getPool, isPostgresEnabled, runPgWrite } from "../db/postgres";

export interface DedupRecord {
  key: string;
  symbol: string;
  signalType: "BUY" | "SELL";
  timeframe: string;
  candleTime: number;
  recordedAt: string;
}

export class SignalDeduplicationService {
  private static DATA_DIR = path.resolve(process.cwd(), "data");
  private static DEDUP_FILE = path.join(SignalDeduplicationService.DATA_DIR, "dedup_records.json");
  private static records: Map<string, DedupRecord> = new Map();
  private static isInitialized = false;

  public static async initFromPostgres(): Promise<void> {
    const pool = getPool();
    if (!isPostgresEnabled() || !pool) return;

    const res = await pool.query<{
      key: string;
      symbol: string;
      signal_type: "BUY" | "SELL";
      timeframe: string;
      candle_time: string | number;
      recorded_at: Date | string;
    }>(
      "SELECT key, symbol, signal_type, timeframe, candle_time, recorded_at FROM dedup_records ORDER BY recorded_at DESC LIMIT 5000"
    );

    this.records.clear();
    for (const r of res.rows) {
      this.records.set(r.key, {
        key: r.key,
        symbol: r.symbol,
        signalType: r.signal_type,
        timeframe: r.timeframe,
        candleTime: Number(r.candle_time),
        recordedAt:
          r.recorded_at instanceof Date ? r.recorded_at.toISOString() : String(r.recorded_at),
      });
    }
    this.isInitialized = true;
  }

  private static ensureStorage(): void {
    if (this.isInitialized) return;

    try {
      if (!fs.existsSync(this.DATA_DIR)) {
        fs.mkdirSync(this.DATA_DIR, { recursive: true });
      }

      if (fs.existsSync(this.DEDUP_FILE)) {
        const raw = fs.readFileSync(this.DEDUP_FILE, "utf-8");
        const list: DedupRecord[] = JSON.parse(raw);
        if (Array.isArray(list)) {
          this.records = new Map(list.map((r) => [r.key, r]));
        }
      } else {
        fs.writeFileSync(this.DEDUP_FILE, JSON.stringify([], null, 2), "utf-8");
      }
    } catch (err) {
      console.error("[SignalDeduplicationService] Init error:", err);
    } finally {
      this.isInitialized = true;
    }
  }

  private static persist(): void {
    if (isPostgresEnabled()) return;
    try {
      if (!fs.existsSync(this.DATA_DIR)) {
        fs.mkdirSync(this.DATA_DIR, { recursive: true });
      }
      const array = Array.from(this.records.values());
      // Keep last 5,000 records to prevent infinite disk growth
      const trimmed = array.slice(-5000);
      fs.writeFileSync(this.DEDUP_FILE, JSON.stringify(trimmed, null, 2), "utf-8");
    } catch (err) {
      console.error("[SignalDeduplicationService] Persist error:", err);
    }
  }

  /**
   * Generates a deterministic deduplication key for a signal event:
   * e.g. "BINANCE:BTCUSDT:1H:EMA_CLOUD_1H:BUY:1795867200"
   */
  public static generateKey(params: {
    exchange?: string;
    symbol: string;
    timeframe: string;
    indicatorId?: string;
    signalType: "BUY" | "SELL";
    candleTime: number;
  }): string {
    const exchange = (params.exchange || "BINANCE").toUpperCase().trim();
    const symbol = params.symbol.toUpperCase().trim();
    const timeframe = (params.timeframe || "1H").toUpperCase().trim();
    const indicatorId = (params.indicatorId || "DEFAULT_INDICATOR")
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, "_")
      .trim();
    const signalType = params.signalType.toUpperCase().trim();
    const candleTime = Math.floor(params.candleTime);

    return `${exchange}:${symbol}:${timeframe}:${indicatorId}:${signalType}:${candleTime}`;
  }

  /**
   * Checks if a signal key has already been dispatched.
   */
  public static isDuplicate(key: string): boolean {
    this.ensureStorage();
    return this.records.has(key);
  }

  /**
   * Records a signal key in the persistent storage.
   */
  public static recordSignal(record: {
    key: string;
    symbol: string;
    signalType: "BUY" | "SELL";
    timeframe: string;
    candleTime: number;
  }): void {
    this.ensureStorage();
    const fullRecord: DedupRecord = {
      key: record.key,
      symbol: record.symbol.toUpperCase(),
      signalType: record.signalType,
      timeframe: record.timeframe.toUpperCase(),
      candleTime: record.candleTime,
      recordedAt: new Date().toISOString(),
    };

    this.records.set(record.key, fullRecord);
    this.persist();
    runPgWrite("recordSignal", (p) =>
      p.query(
        `INSERT INTO dedup_records (key, symbol, signal_type, timeframe, candle_time, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (key) DO NOTHING`,
        [
          fullRecord.key,
          fullRecord.symbol,
          fullRecord.signalType,
          fullRecord.timeframe,
          fullRecord.candleTime,
          fullRecord.recordedAt,
        ]
      )
    );
  }

  /**
   * Removes a key (useful for re-testing or manual invalidation).
   */
  public static remove(key: string): boolean {
    this.ensureStorage();
    const deleted = this.records.delete(key);
    if (deleted) {
      this.persist();
      runPgWrite("removeDedup", (p) => p.query("DELETE FROM dedup_records WHERE key = $1", [key]));
    }
    return deleted;
  }

  /**
   * Returns all stored records.
   */
  public static getAll(): DedupRecord[] {
    this.ensureStorage();
    return Array.from(this.records.values());
  }

  /**
   * Clears all deduplication records.
   */
  public static clear(): void {
    this.ensureStorage();
    this.records.clear();
    this.persist();
    runPgWrite("clearDedup", (p) => p.query("TRUNCATE TABLE dedup_records"));
  }
}
