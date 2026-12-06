/**
 * Signal Notification Service
 * Orchestrates signal ingestion, deduplication checks, Telegram dispatch,
 * configuration persistence, and notification audit history.
 */

import fs from "fs";
import path from "path";
import { TelegramService, type SignalData } from "./telegramService";
import { SignalDeduplicationService } from "./signalDeduplicationService";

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
    return this.getConfig(userId);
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
    const cryptoName = signal.cryptoName || TelegramService.resolveCryptoName(signal.symbol);
    const tradingPair = TelegramService.formatTradingPair(signal.symbol);
    const timeframe = TelegramService.formatTimeframe(signal.timeframe);
    const signalTime = TelegramService.formatSignalTime(signal.candleTime);
    const indicatorName = signal.indicatorName || "EMA Cloud + 1H BUY SELL Signal";

    // 2. Generate deterministic per-user deduplication key
    const dedupKey = SignalDeduplicationService.generateKey({
      exchange: `${signal.exchange || "BINANCE"}:${userId}`,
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
      userHistory.push(historyItem);
      this.persistHistory();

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
      userHistory.push(historyItem);
      this.persistHistory();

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
      userHistory.push(historyItem);
      this.persistHistory();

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
      userHistory.push(historyItem);
      this.persistHistory();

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
      userHistory.push(historyItem);
      this.persistHistory();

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
      this.persistHistory();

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
      this.persistHistory();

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
  }
}
