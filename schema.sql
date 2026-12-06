-- PostgreSQL Schema for Personal Trading Dashboard (pgAdmin / Live Server)
-- Safe to run multiple times (uses IF NOT EXISTS).
-- The backend also runs these statements automatically on startup when DATABASE_URL is set.

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN', 'ADMIN')),
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
