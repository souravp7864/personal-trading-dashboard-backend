import { Pool } from "pg";
import fs from "fs";
import path from "path";

let pool: Pool | null = null;
let pgReady = false;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN', 'ADMIN')),
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS telegram_configs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bot_name TEXT NOT NULL DEFAULT '',
  bot_token TEXT NOT NULL DEFAULT '',
  chat_id TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  buy_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sell_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notification_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  crypto TEXT NOT NULL,
  trading_pair TEXT NOT NULL,
  signal_type TEXT NOT NULL CHECK (signal_type IN ('BUY', 'SELL')),
  signal_price DOUBLE PRECISION NOT NULL,
  timeframe TEXT NOT NULL,
  signal_time TEXT NOT NULL,
  candle_timestamp BIGINT NOT NULL,
  indicator TEXT NOT NULL,
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('success', 'failed', 'duplicate', 'disabled')),
  error_message TEXT,
  telegram_message_id BIGINT,
  dedup_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retried_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_notification_history_user_created
  ON notification_history (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dedup_records (
  key TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  signal_type TEXT NOT NULL CHECK (signal_type IN ('BUY', 'SELL')),
  timeframe TEXT NOT NULL,
  candle_time BIGINT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pine_scripts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_username TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pine_scripts_user_updated
  ON pine_scripts (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_workspaces (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  workspace_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS liquidity_heatmap_snapshots (
  id BIGSERIAL PRIMARY KEY,
  exchange TEXT NOT NULL,
  symbol TEXT NOT NULL,
  market_type TEXT NOT NULL CHECK (market_type IN ('futures', 'spot')),
  snapshot_time BIGINT NOT NULL,
  price_step DOUBLE PRECISION NOT NULL,
  levels_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_bid_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_ask_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'binance_depth',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_liq_heatmap_unique
  ON liquidity_heatmap_snapshots (exchange, symbol, market_type, snapshot_time, price_step);

CREATE INDEX IF NOT EXISTS idx_liq_heatmap_lookup
  ON liquidity_heatmap_snapshots (exchange, symbol, market_type, snapshot_time DESC);
`;

export function isPostgresEnabled(): boolean {
  return pgReady && pool !== null;
}

export function getPool(): Pool | null {
  return pool;
}

export async function initPostgres(): Promise<boolean> {
  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    console.log("[DB] DATABASE_URL not set — using local JSON storage in backend/data/.");
    return false;
  }

  const useSsl =
    process.env.PGSSL === "true" ||
    databaseUrl.includes("sslmode=require") ||
    databaseUrl.includes("ssl=true");

  const maxAttempts = 3;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const candidatePool = new Pool({
      connectionString: databaseUrl,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 25_000,
      keepAlive: true,
    });

    try {
      await candidatePool.query("SELECT 1");
      await candidatePool.query(SCHEMA_SQL);
      pool = candidatePool;
      pgReady = true;
      await migrateJsonDataIfEmpty();
      console.log("[DB] Connected to PostgreSQL and verified schema.");
      return true;
    } catch (err) {
      lastErr = err;
      await candidatePool.end().catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts) {
        console.warn(`[DB] Connection attempt ${attempt}/${maxAttempts} failed (${msg}). Retrying in 2s...`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  pool = null;
  pgReady = false;
  console.warn(
    `[DB] Could not connect to PostgreSQL after ${maxAttempts} attempts (${lastErr instanceof Error ? lastErr.message : String(lastErr)}). Running with local JSON storage fallback.`
  );
  return false;
}

async function migrateJsonDataIfEmpty(): Promise<void> {
  if (!pool) return;
  const dataDir = path.resolve(process.cwd(), "data");
  if (!fs.existsSync(dataDir)) return;

  // 1. Migrate auth_secret.txt -> app_settings
  const secretFile = path.join(dataDir, "auth_secret.txt");
  if (fs.existsSync(secretFile)) {
    const secret = fs.readFileSync(secretFile, "utf-8").trim();
    if (secret.length >= 16) {
      await pool.query(
        `INSERT INTO app_settings (key, value) VALUES ('auth_secret', $1) ON CONFLICT (key) DO NOTHING`,
        [secret]
      );
    }
  }

  // 2. Migrate users.json -> users
  const usersRes = await pool.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM users");
  const existingUsersCount = Number(usersRes.rows[0]?.cnt || 0);
  const usersFile = path.join(dataDir, "users.json");
  if (existingUsersCount === 0 && fs.existsSync(usersFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(usersFile, "utf-8"));
      if (Array.isArray(parsed)) {
        for (const u of parsed) {
          await pool.query(
            `INSERT INTO users (id, username, role, salt, password_hash, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO NOTHING`,
            [u.id, u.username, u.role, u.salt, u.passwordHash, u.createdAt || new Date().toISOString()]
          );
        }
        console.log(`[DB] Migrated ${parsed.length} user(s) from users.json to PostgreSQL.`);
      }
    } catch (err) {
      console.warn("[DB] Failed to migrate users.json:", err);
    }
  }

  // 3. Migrate telegram_configs_by_user.json -> telegram_configs
  const cfgRes = await pool.query<{ cnt: string }>(
    "SELECT COUNT(*)::text AS cnt FROM telegram_configs"
  );
  const cfgFile = path.join(dataDir, "telegram_configs_by_user.json");
  if (Number(cfgRes.rows[0]?.cnt || 0) === 0 && fs.existsSync(cfgFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgFile, "utf-8")) as Record<
        string,
        {
          botName?: string;
          botToken?: string;
          chatId?: string;
          enabled?: boolean;
          buyEnabled?: boolean;
          sellEnabled?: boolean;
        }
      >;
      for (const [userId, cfg] of Object.entries(parsed || {})) {
        await pool.query(
          `INSERT INTO telegram_configs (user_id, bot_name, bot_token, chat_id, enabled, buy_enabled, sell_enabled)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (user_id) DO NOTHING`,
          [
            userId,
            cfg.botName || "",
            cfg.botToken || "",
            cfg.chatId || "",
            cfg.enabled !== undefined ? Boolean(cfg.enabled) : true,
            cfg.buyEnabled !== undefined ? Boolean(cfg.buyEnabled) : true,
            cfg.sellEnabled !== undefined ? Boolean(cfg.sellEnabled) : true,
          ]
        );
      }
      console.log("[DB] Migrated telegram_configs_by_user.json to PostgreSQL.");
    } catch (err) {
      console.warn("[DB] Failed to migrate telegram_configs_by_user.json:", err);
    }
  }

  // 4. Migrate notification_history_by_user.json -> notification_history
  const histRes = await pool.query<{ cnt: string }>(
    "SELECT COUNT(*)::text AS cnt FROM notification_history"
  );
  const histFile = path.join(dataDir, "notification_history_by_user.json");
  if (Number(histRes.rows[0]?.cnt || 0) === 0 && fs.existsSync(histFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(histFile, "utf-8")) as Record<
        string,
        {
          id: string;
          crypto: string;
          tradingPair: string;
          signalType: "BUY" | "SELL";
          signalPrice: number;
          timeframe: string;
          signalTime: string;
          candleTimestamp: number;
          indicator: string;
          deliveryStatus: "success" | "failed" | "duplicate" | "disabled";
          errorMessage?: string;
          telegramMessageId?: number;
          dedupKey: string;
          createdAt: string;
          retriedAt?: string;
        }[]
      >;
      let count = 0;
      for (const [userId, list] of Object.entries(parsed || {})) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          await pool.query(
            `INSERT INTO notification_history (
              id, user_id, crypto, trading_pair, signal_type, signal_price, timeframe,
              signal_time, candle_timestamp, indicator, delivery_status, error_message,
              telegram_message_id, dedup_key, created_at, retried_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
            ON CONFLICT (id) DO NOTHING`,
            [
              item.id,
              userId,
              item.crypto,
              item.tradingPair,
              item.signalType,
              item.signalPrice,
              item.timeframe,
              item.signalTime,
              item.candleTimestamp,
              item.indicator,
              item.deliveryStatus,
              item.errorMessage ?? null,
              item.telegramMessageId ?? null,
              item.dedupKey,
              item.createdAt || new Date().toISOString(),
              item.retriedAt ?? null,
            ]
          );
          count++;
        }
      }
      if (count > 0) {
        console.log(`[DB] Migrated ${count} notification history item(s) to PostgreSQL.`);
      }
    } catch (err) {
      console.warn("[DB] Failed to migrate notification_history_by_user.json:", err);
    }
  }

  // 5. Migrate dedup_records.json -> dedup_records
  const dedupRes = await pool.query<{ cnt: string }>(
    "SELECT COUNT(*)::text AS cnt FROM dedup_records"
  );
  const dedupFile = path.join(dataDir, "dedup_records.json");
  if (Number(dedupRes.rows[0]?.cnt || 0) === 0 && fs.existsSync(dedupFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(dedupFile, "utf-8"));
      if (Array.isArray(parsed)) {
        for (const r of parsed) {
          await pool.query(
            `INSERT INTO dedup_records (key, symbol, signal_type, timeframe, candle_time, recorded_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (key) DO NOTHING`,
            [
              r.key,
              r.symbol,
              r.signalType,
              r.timeframe,
              r.candleTime,
              r.recordedAt || new Date().toISOString(),
            ]
          );
        }
        console.log(`[DB] Migrated ${parsed.length} dedup record(s) to PostgreSQL.`);
      }
    } catch (err) {
      console.warn("[DB] Failed to migrate dedup_records.json:", err);
    }
  }
}

export function runPgWrite(label: string, fn: (p: Pool) => Promise<unknown>): void {
  if (!pgReady || !pool) return;
  fn(pool).catch((err) => {
    console.error(`[DB] ${label} error:`, err);
  });
}
