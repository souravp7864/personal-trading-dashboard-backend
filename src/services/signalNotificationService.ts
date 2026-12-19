/**
 * Signal Notification Service
 * Orchestrates signal ingestion, deduplication checks, Telegram dispatch,
 * configuration persistence, and notification audit history.
 */

import fs from "fs";
import path from "path";
import { TelegramService, type SignalData } from "./telegramService";
import { SignalDeduplicationService } from "./signalDeduplicationService";
import { getPool, isPostgresEnabled, runPgWrite } from "../db/postgres";

export interface TelegramConfig {
  botName?: string;
  botToken: string;
  chatId: string;
  enabled: boolean;
  buyEnabled: boolean;
  sellEnabled: boolean;
}

export interface SanitizedTelegramConfig {
  botName: string;
  hasToken: boolean;
  tokenPreview: string;
  chatId: string;
  enabled: boolean;
  buyEnabled: boolean;
  sellEnabled: boolean;
}

export interface NotificationHistoryItem {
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
}

export interface ProcessSignalResult {
  success: boolean;
  status: "delivered" | "duplicate" | "disabled" | "failed";
  message: string;
  historyId?: string;
  dedupKey?: string;
  telegramMessageId?: number;
}

export class SignalNotificationService {
  private static DATA_DIR = path.resolve(process.cwd(), "data");
  private static CONFIG_FILE = path.join(
    SignalNotificationService.DATA_DIR,
    "telegram_configs_by_user.json"
  );
  private static HISTORY_FILE = path.join(
    SignalNotificationService.DATA_DIR,
    "notification_history_by_user.json"
  );

  private static configsByUser: Map<string, TelegramConfig> = new Map();
  private static historyByUser: Map<string, NotificationHistoryItem[]> = new Map();
  private static isInitialized = false;

  public static async initFromPostgres(): Promise<void> {
    const pool = getPool();
    if (!isPostgresEnabled() || !pool) return;

    const cfgRes = await pool.query<{
      user_id: string;
      bot_name: string;
      bot_token: string;
      chat_id: string;
      enabled: boolean;
      buy_enabled: boolean;
      sell_enabled: boolean;
    }>(
      "SELECT user_id, bot_name, bot_token, chat_id, enabled, buy_enabled, sell_enabled FROM telegram_configs"
    );
    this.configsByUser.clear();
    for (const row of cfgRes.rows) {
      this.configsByUser.set(row.user_id, {
        botName: row.bot_name || "",
        botToken: row.bot_token || "",
        chatId: row.chat_id || "",
        enabled: row.enabled,
        buyEnabled: row.buy_enabled,
        sellEnabled: row.sell_enabled,
      });
    }

    const histRes = await pool.query<{
      id: string;
      user_id: string;
      crypto: string;
      trading_pair: string;
      signal_type: "BUY" | "SELL";
      signal_price: number;
      timeframe: string;
      signal_time: string;
      candle_timestamp: string | number;
      indicator: string;
      delivery_status: "success" | "failed" | "duplicate" | "disabled";
      error_message: string | null;
      telegram_message_id: string | number | null;
      dedup_key: string;
      created_at: Date | string;
      retried_at: Date | string | null;
    }>("SELECT * FROM notification_history ORDER BY created_at ASC");

    this.historyByUser.clear();
    for (const row of histRes.rows) {
      const list = this.historyByUser.get(row.user_id) || [];
      list.push({
        id: row.id,
        crypto: row.crypto,
        tradingPair: row.trading_pair,
        signalType: row.signal_type,
        signalPrice: Number(row.signal_price),
        timeframe: row.timeframe,
        signalTime: row.signal_time,
        candleTimestamp: Number(row.candle_timestamp),
        indicator: row.indicator,
        deliveryStatus: row.delivery_status,
        errorMessage: row.error_message ?? undefined,
        telegramMessageId:
          row.telegram_message_id !== null ? Number(row.telegram_message_id) : undefined,
        dedupKey: row.dedup_key,
        createdAt:
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        retriedAt: row.retried_at
          ? row.retried_at instanceof Date
            ? row.retried_at.toISOString()
            : String(row.retried_at)
          : undefined,
      });
      this.historyByUser.set(row.user_id, list);
    }

    this.isInitialized = true;
  }

  private static defaultConfig(): TelegramConfig {
    return {
      botName: "",
      botToken: "",
      chatId: "",
      enabled: true,
      buyEnabled: true,
      sellEnabled: true,
    };
  }

  private static ensureStorage(): void {
    if (this.isInitialized) return;

    try {
      if (!fs.existsSync(this.DATA_DIR)) {
        fs.mkdirSync(this.DATA_DIR, { recursive: true });
      }

      if (fs.existsSync(this.CONFIG_FILE)) {
        const raw = fs.readFileSync(this.CONFIG_FILE, "utf-8");
        const parsed = JSON.parse(raw) as Record<string, Partial<TelegramConfig>>;
        if (parsed && typeof parsed === "object") {
          Object.entries(parsed).forEach(([userId, cfg]) => {
            this.configsByUser.set(userId, {
              botName: cfg.botName || "",
              botToken: cfg.botToken || "",
              chatId: cfg.chatId || "",
              enabled: cfg.enabled !== undefined ? cfg.enabled : true,
              buyEnabled: cfg.buyEnabled !== undefined ? cfg.buyEnabled : true,
              sellEnabled: cfg.sellEnabled !== undefined ? cfg.sellEnabled : true,
            });
          });
        }
      } else {
        fs.writeFileSync(this.CONFIG_FILE, JSON.stringify({}, null, 2), "utf-8");
      }

      if (fs.existsSync(this.HISTORY_FILE)) {
        const raw = fs.readFileSync(this.HISTORY_FILE, "utf-8");
        const parsed = JSON.parse(raw) as Record<string, NotificationHistoryItem[]>;
        if (parsed && typeof parsed === "object") {
          Object.entries(parsed).forEach(([userId, list]) => {
            if (Array.isArray(list)) {
              this.historyByUser.set(userId, list);
            }
          });
        }
      } else {
        fs.writeFileSync(this.HISTORY_FILE, JSON.stringify({}, null, 2), "utf-8");
      }
    } catch (err) {
      console.error("[SignalNotificationService] Init error:", err);
    } finally {
      this.isInitialized = true;
    }
  }

  private static getOrCreateUserConfig(userId: string): TelegramConfig {
    this.ensureStorage();
    let cfg = this.configsByUser.get(userId);
    if (!cfg) {
      cfg = this.defaultConfig();
      this.configsByUser.set(userId, cfg);
    }
    return cfg;
  }

  private static getUserHistoryList(userId: string): NotificationHistoryItem[] {
    this.ensureStorage();
    let list = this.historyByUser.get(userId);
    if (!list) {
      list = [];
      this.historyByUser.set(userId, list);
    }
    return list;
  }

  private static persistConfig(): void {
    if (isPostgresEnabled()) return;
    try {
      if (!fs.existsSync(this.DATA_DIR)) {
        fs.mkdirSync(this.DATA_DIR, { recursive: true });
      }
      const obj = Object.fromEntries(this.configsByUser.entries());
      fs.writeFileSync(this.CONFIG_FILE, JSON.stringify(obj, null, 2), "utf-8");
    } catch (err) {
      console.error("[SignalNotificationService] Persist config error:", err);
    }
  }

  private static persistHistory(): void {
    if (isPostgresEnabled()) return;
    try {
      if (!fs.existsSync(this.DATA_DIR)) {
        fs.mkdirSync(this.DATA_DIR, { recursive: true });
      }
      const obj: Record<string, NotificationHistoryItem[]> = {};
      this.historyByUser.forEach((list, userId) => {
        obj[userId] = list.slice(-1000);
      });
      fs.writeFileSync(this.HISTORY_FILE, JSON.stringify(obj, null, 2), "utf-8");
    } catch (err) {
      console.error("[SignalNotificationService] Persist history error:", err);
    }
  }

  public static getRawBotToken(userId: string): string {
    return this.getOrCreateUserConfig(userId).botToken || "";
  }

  /**
   * Returns sanitized configuration for the authenticated user.
   * Never leaks full Bot Token to client.
   */
  public static getConfig(userId: string): SanitizedTelegramConfig {
    const cfg = this.getOrCreateUserConfig(userId);
    const token = cfg.botToken || "";
    let tokenPreview = "";
    if (token.length > 8) {
      tokenPreview = `${token.slice(0, 4)}••••••••${token.slice(-4)}`;
    } else if (token.length > 0) {
      tokenPreview = "••••••••";
    }

    return {
      botName: cfg.botName || "",
      hasToken: Boolean(token && token.trim().length > 0),
      tokenPreview,
      chatId: cfg.chatId || "",
      enabled: cfg.enabled,
      buyEnabled: cfg.buyEnabled,
      sellEnabled: cfg.sellEnabled,
    };
  }

  /**
   * Updates configuration settings for the authenticated user.
   */
  public static updateConfig(
    userId: string,
    updates: {
      botName?: string;
      botToken?: string;
      chatId?: string;
      enabled?: boolean;
      buyEnabled?: boolean;
      sellEnabled?: boolean;
    }
  ): SanitizedTelegramConfig {
    const cfg = this.getOrCreateUserConfig(userId);

    if (updates.botName !== undefined) {
      cfg.botName = updates.botName.trim();
    }
    if (updates.botToken !== undefined) {
      cfg.botToken = updates.botToken.trim();
    }
    if (updates.chatId !== undefined) {
      cfg.chatId = updates.chatId.trim();
    }
    if (updates.enabled !== undefined) {
      cfg.enabled = Boolean(updates.enabled);
    }
    if (updates.buyEnabled !== undefined) {
      cfg.buyEnabled = Boolean(updates.buyEnabled);
    }
    if (updates.sellEnabled !== undefined) {
      cfg.sellEnabled = Boolean(updates.sellEnabled);
    }

    this.persistConfig();
    runPgWrite("upsertTelegramConfig", (p) =>
      p.query(
        `INSERT INTO telegram_configs (user_id, bot_name, bot_token, chat_id, enabled, buy_enabled, sell_enabled, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           bot_name = EXCLUDED.bot_name,
           bot_token = EXCLUDED.bot_token,
           chat_id = EXCLUDED.chat_id,
           enabled = EXCLUDED.enabled,
           buy_enabled = EXCLUDED.buy_enabled,
           sell_enabled = EXCLUDED.sell_enabled,
           updated_at = NOW()`,
        [
          userId,
          cfg.botName || "",
          cfg.botToken || "",
          cfg.chatId || "",
          cfg.enabled,
          cfg.buyEnabled,
          cfg.sellEnabled,
        ]
      )
    );
    return this.getConfig(userId);
  }

  private static recordHistoryItem(userId: string, item: NotificationHistoryItem): void {
    const userHistory = this.getUserHistoryList(userId);
    userHistory.push(item);
    this.persistHistory();
    runPgWrite("insertHistory", (p) =>
      p.query(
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
          item.createdAt,
          item.retriedAt ?? null,
        ]
      )
    );
  }

  private static updateHistoryItem(item: NotificationHistoryItem): void {
    this.persistHistory();
    runPgWrite("updateHistory", (p) =>
      p.query(
        `UPDATE notification_history
         SET delivery_status = $2, error_message = $3, telegram_message_id = $4, retried_at = $5
         WHERE id = $1`,
        [
          item.id,
          item.deliveryStatus,
          item.errorMessage ?? null,
          item.telegramMessageId ?? null,
          item.retriedAt ?? null,
        ]
      )
    );
  }

  /**
   * Returns notification history for the authenticated user ordered newest first.
   */
  public static getHistory(userId: string, limit = 100): NotificationHistoryItem[] {
    return this.getUserHistoryList(userId).slice().reverse().slice(0, limit);
  }

  /**
   * Processes a real-time BUY or SELL signal for the authenticated user's Telegram config.
   */
  public static async processSignal(
    userId: string,
    signal: SignalData
  ): Promise<ProcessSignalResult> {
    this.ensureStorage();

    // 1. Validation
    if (!signal || !signal.symbol || !signal.signalType || isNaN(signal.signalPrice)) {
      return {
        success: false,
        status: "failed",
        message: "Invalid signal payload. Required: symbol, signalType (BUY/SELL), signalPrice",
      };
    }

    const cfg = this.getOrCreateUserConfig(userId);
    const userHistory = this.getUserHistoryList(userId);

    const signalType = signal.signalType === "BUY" ? "BUY" : "SELL";
    const isIndian = TelegramService.isIndianMarketSignal(
      signal.symbol,
      signal.exchange,
      signal.marketType
    );
    const resolvedExchange = isIndian
      ? TelegramService.resolveIndianExchange(signal.symbol, signal.exchange)
      : signal.exchange || "BINANCE";
    const cryptoName =
      signal.cryptoName ||
      TelegramService.resolveAssetName(signal.symbol, signal.marketType, resolvedExchange);
    const tradingPair = TelegramService.formatTradingPair(
      signal.symbol,
      signal.marketType,
      resolvedExchange
    );
    const timeframe = TelegramService.formatTimeframe(signal.timeframe);
    const signalTime = TelegramService.formatSignalTime(signal.candleTime);
    const indicatorName =
      signal.indicatorName ||
      (isIndian ? "Indian Stocks Signal" : "EMA Cloud + 1H BUY SELL Signal");

    // 2. Generate deterministic per-user deduplication key
    const dedupKey = SignalDeduplicationService.generateKey({
      exchange: `${resolvedExchange}:${userId}`,
      symbol: signal.symbol,
      timeframe,
      indicatorId: indicatorName,
      signalType,
      candleTime: signal.candleTime,
    });

    // 3. Deduplication check
    if (SignalDeduplicationService.isDuplicate(dedupKey)) {
      return {
        success: true,
        status: "duplicate",
        message: `Signal already notified for ${tradingPair} on candle ${signalTime}`,
        dedupKey,
      };
    }

    // 4. Feature Toggle Checks
    if (!cfg.enabled) {
      const historyItem: NotificationHistoryItem = {
        id: `sig_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        crypto: cryptoName,
        tradingPair,
        signalType,
        signalPrice: signal.signalPrice,
        timeframe,
        signalTime,
        candleTimestamp: signal.candleTime,
        indicator: indicatorName,
        deliveryStatus: "disabled",
        errorMessage: "Telegram notifications disabled in user settings",
        dedupKey,
        createdAt: new Date().toISOString(),
      };
      this.recordHistoryItem(userId, historyItem);

      return {
        success: false,
        status: "disabled",
        message: "Telegram notifications are currently disabled in settings",
        dedupKey,
      };
    }

    if (signalType === "BUY" && !cfg.buyEnabled) {
      return {
        success: false,
        status: "disabled",
        message: "BUY signal notifications are disabled in settings",
        dedupKey,
      };
    }

    if (signalType === "SELL" && !cfg.sellEnabled) {
      return {
        success: false,
        status: "disabled",
        message: "SELL signal notifications are disabled in settings",
        dedupKey,
      };
    }

    // Check configuration completeness
    const token = cfg.botToken;
    const chatId = cfg.chatId;

    if (!token) {
      const historyItem: NotificationHistoryItem = {
        id: `sig_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        crypto: cryptoName,
        tradingPair,
        signalType,
        signalPrice: signal.signalPrice,
        timeframe,
        signalTime,
        candleTimestamp: signal.candleTime,
        indicator: indicatorName,
        deliveryStatus: "failed",
        errorMessage: "Telegram Bot Token not configured",
        dedupKey,
        createdAt: new Date().toISOString(),
      };
      this.recordHistoryItem(userId, historyItem);

      return {
        success: false,
        status: "failed",
        message: "Telegram Bot Token is missing in configuration",
        historyId: historyItem.id,
        dedupKey,
      };
    }

    if (!chatId) {
      const historyItem: NotificationHistoryItem = {
        id: `sig_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        crypto: cryptoName,
        tradingPair,
        signalType,
        signalPrice: signal.signalPrice,
        timeframe,
        signalTime,
        candleTimestamp: signal.candleTime,
        indicator: indicatorName,
        deliveryStatus: "failed",
        errorMessage: "Telegram Chat ID not configured",
        dedupKey,
        createdAt: new Date().toISOString(),
      };
      this.recordHistoryItem(userId, historyItem);

      return {
        success: false,
        status: "failed",
        message: "Telegram Chat ID is missing in configuration",
        historyId: historyItem.id,
        dedupKey,
      };
    }

    // 5. Format & Dispatch Message
    const formattedMessage = TelegramService.formatSignalMessage({
      ...signal,
      cryptoName,
      timeframe,
      indicatorName,
    });

    const historyId = `sig_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    try {
      const tgRes = await TelegramService.sendMessage(token, chatId, formattedMessage);

      // Record successful deduplication
      SignalDeduplicationService.recordSignal({
        key: dedupKey,
        symbol: signal.symbol,
        signalType,
        timeframe,
        candleTime: signal.candleTime,
      });

      // Record in history
      const historyItem: NotificationHistoryItem = {
        id: historyId,
        crypto: cryptoName,
        tradingPair,
        signalType,
        signalPrice: signal.signalPrice,
        timeframe,
        signalTime,
        candleTimestamp: signal.candleTime,
        indicator: indicatorName,
        deliveryStatus: "success",
        telegramMessageId: tgRes.message_id,
        dedupKey,
        createdAt: new Date().toISOString(),
      };
      this.recordHistoryItem(userId, historyItem);

      return {
        success: true,
        status: "delivered",
        message: `Telegram ${signalType} notification delivered successfully`,
        historyId,
        dedupKey,
        telegramMessageId: tgRes.message_id,
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);

      const historyItem: NotificationHistoryItem = {
        id: historyId,
        crypto: cryptoName,
        tradingPair,
        signalType,
        signalPrice: signal.signalPrice,
        timeframe,
        signalTime,
        candleTimestamp: signal.candleTime,
        indicator: indicatorName,
        deliveryStatus: "failed",
        errorMessage: errMsg,
        dedupKey,
        createdAt: new Date().toISOString(),
      };
      this.recordHistoryItem(userId, historyItem);

      return {
        success: false,
        status: "failed",
        message: `Failed to deliver Telegram notification: ${errMsg}`,
        historyId,
        dedupKey,
      };
    }
  }

  /**
   * Retries delivering a failed notification from the user's history.
   */
  public static async retryNotification(
    userId: string,
    historyId: string
  ): Promise<ProcessSignalResult> {
    this.ensureStorage();

    const userHistory = this.getUserHistoryList(userId);
    const item = userHistory.find((h) => h.id === historyId);
    if (!item) {
      return {
        success: false,
        status: "failed",
        message: `Notification record ${historyId} not found`,
      };
    }

    const cfg = this.getOrCreateUserConfig(userId);
    const token = cfg.botToken;
    const chatId = cfg.chatId;

    if (!token || !chatId) {
      return {
        success: false,
        status: "failed",
        message: "Bot Token and Chat ID must be configured to retry",
      };
    }

    const formattedMessage = TelegramService.formatSignalMessage({
      symbol: item.tradingPair.replace("/", ""),
      cryptoName: item.crypto,
      signalType: item.signalType,
      signalPrice: item.signalPrice,
      timeframe: item.timeframe,
      candleTime: item.candleTimestamp,
      indicatorName: item.indicator,
    });

    try {
      const tgRes = await TelegramService.sendMessage(token, chatId, formattedMessage);

      item.deliveryStatus = "success";
      item.telegramMessageId = tgRes.message_id;
      item.errorMessage = undefined;
      item.retriedAt = new Date().toISOString();
      this.updateHistoryItem(item);

      SignalDeduplicationService.recordSignal({
        key: item.dedupKey,
        symbol: item.tradingPair.replace("/", ""),
        signalType: item.signalType,
        timeframe: item.timeframe,
        candleTime: item.candleTimestamp,
      });

      return {
        success: true,
        status: "delivered",
        message: "Retry delivered successfully",
        historyId: item.id,
        telegramMessageId: tgRes.message_id,
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      item.errorMessage = `Retry failed: ${errMsg}`;
      item.retriedAt = new Date().toISOString();
      this.updateHistoryItem(item);

      return {
        success: false,
        status: "failed",
        message: `Retry failed: ${errMsg}`,
        historyId: item.id,
      };
    }
  }

  /**
   * Clears notification history for the authenticated user.
   */
  public static clearHistory(userId: string): void {
    this.ensureStorage();
    this.historyByUser.set(userId, []);
    this.persistHistory();
    runPgWrite("clearHistory", (p) =>
      p.query("DELETE FROM notification_history WHERE user_id = $1", [userId])
    );
  }
}
