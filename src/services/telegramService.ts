/**
 * Telegram Bot API Service
 * Handles direct communication with the official Telegram Bot API.
 * Keeps Bot Token secure on the backend and formats BUY/SELL signals.
 */

export interface TelegramBotInfo {
  id: number;
  is_bot: boolean;
  first_name: string;
  username: string;
  can_join_groups?: boolean;
  can_read_all_group_messages?: boolean;
}

export interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
}

export interface TelegramMessageResult {
  message_id: number;
  chat: {
    id: number | string;
    type: string;
    title?: string;
    username?: string;
  };
  date: number;
  text: string;
}

export interface SignalData {
  marketType?: "crypto" | "indian";
  cryptoName?: string;
  symbol: string;           // e.g. "BTCUSDT", "RELIANCE.NS", "^NSEI"
  signalType: "BUY" | "SELL";
  signalPrice: number;      // e.g. 91250.50 or 25728.55
  timeframe: string;        // e.g. "1H", "15m"
  candleTime: number;       // unix timestamp in seconds
  indicatorName?: string;   // e.g. "EMA Cloud + 1H BUY SELL Signal"
  exchange?: string;        // e.g. "BINANCE", "NSE", "BSE"
}

const INDIAN_NAME_MAP: Record<string, string> = {
  "^NSEI": "NIFTY 50",
  "^NSEBANK": "BANK NIFTY",
  "^BSESN": "SENSEX",
  "^CNXFIN": "FIN NIFTY",
  "^CNXIT": "NIFTY IT",
  RELIANCE: "Reliance Industries",
  TCS: "TCS",
  INFY: "Infosys",
  HDFCBANK: "HDFC Bank",
  ICICIBANK: "ICICI Bank",
  SBIN: "State Bank of India",
  ITC: "ITC",
  BHARTIARTL: "Bharti Airtel",
  KOTAKBANK: "Kotak Mahindra Bank",
  LT: "Larsen & Toubro",
  AXISBANK: "Axis Bank",
  BAJFINANCE: "Bajaj Finance",
  MARUTI: "Maruti Suzuki",
  TATAMOTORS: "Tata Motors",
  TATASTEEL: "Tata Steel",
  WIPRO: "Wipro",
  HCLTECH: "HCL Technologies",
  SUNPHARMA: "Sun Pharma",
  ADANIENT: "Adani Enterprises",
  ADANIPORTS: "Adani Ports",
};

// Common crypto symbol to human-readable full name mapping
const CRYPTO_NAME_MAP: Record<string, string> = {
  BTC: "Bitcoin",
  ETH: "Ethereum",
  SOL: "Solana",
  BNB: "BNB",
  XRP: "XRP",
  ADA: "Cardano",
  DOGE: "Dogecoin",
  AVAX: "Avalanche",
  DOT: "Polkadot",
  MATIC: "Polygon",
  POL: "Polygon",
  LINK: "Chainlink",
  SHIB: "Shiba Inu",
  LTC: "Litecoin",
  SUI: "Sui",
  NEAR: "NEAR Protocol",
  APT: "Aptos",
  PEPE: "Pepe",
  UNI: "Uniswap",
  ICP: "Internet Computer",
  TRX: "TRON",
  ATOM: "Cosmos",
  ETC: "Ethereum Classic",
  XLM: "Stellar",
  XMR: "Monero",
  FIL: "Filecoin",
  RENDER: "Render",
  ARB: "Arbitrum",
  OP: "Optimism",
  INJ: "Injective",
  TIA: "Celestia",
  FTM: "Fantom",
  KAS: "Kaspa",
  STX: "Stacks",
  AAVE: "Aave",
  MKR: "Maker",
  HBAR: "Hedera",
  ALGO: "Algorand",
  VET: "VeChain",
  TAO: "Bittensor",
  FET: "Artificial Superintelligence Alliance",
  WIF: "dogwifhat",
  BONK: "Bonk",
  FLOKI: "Floki",
};

export class TelegramService {
  private static TELEGRAM_API_BASE = "https://api.telegram.org";

  /**
   * Resolves cryptocurrency name from symbol or base asset.
   * e.g. "BTCUSDT" -> "Bitcoin", "ETHUSDT" -> "Ethereum", "SOLUSDT" -> "Solana"
   */
  public static resolveCryptoName(symbol: string): string {
    const clean = symbol.toUpperCase().trim();
    // Strip common quote currencies: USDT, BUSD, USDC, USD, EUR, BTC
    const baseAsset = clean.replace(/(USDT|USDC|BUSD|FDUSD|USD|EUR|BTC|ETH)$/, "");
    if (CRYPTO_NAME_MAP[baseAsset]) {
      return CRYPTO_NAME_MAP[baseAsset];
    }
    // Fallback: title-case or uppercase baseAsset
    return baseAsset || clean;
  }

  public static isIndianMarketSignal(
    symbol: string,
    exchange?: string,
    marketType?: "crypto" | "indian"
  ): boolean {
    const cleanSym = symbol.toUpperCase().trim();
    const isSymbolIndian =
      cleanSym.endsWith(".NS") ||
      cleanSym.endsWith(".BO") ||
      cleanSym.startsWith("^NSE") ||
      cleanSym.startsWith("^BSE") ||
      cleanSym.startsWith("^CNX") ||
      cleanSym.endsWith("1!") ||
      cleanSym.endsWith("2!");
    if (isSymbolIndian) return true;

    // Never misclassify crypto pairs as Indian Market even if caller passed marketType="indian"
    if (/(USDT|USDC|BUSD|FDUSD|USD|EUR)$/.test(cleanSym)) {
      return false;
    }

    if (marketType === "indian") return true;
    if (marketType === "crypto") return false;
    const cleanEx = (exchange || "").toUpperCase().trim();
    return cleanEx === "NSE" || cleanEx === "BSE" || cleanEx === "MCX";
  }

  public static resolveIndianExchange(symbol: string, exchange?: string): string {
    const cleanEx = (exchange || "").toUpperCase().trim();
    if (cleanEx === "NSE" || cleanEx === "BSE") return cleanEx;
    const cleanSym = symbol.toUpperCase().trim();
    if (cleanSym.endsWith(".BO") || cleanSym.startsWith("^BSE")) return "BSE";
    return "NSE";
  }

  public static resolveAssetName(
    symbol: string,
    marketType?: "crypto" | "indian",
    exchange?: string
  ): string {
    if (this.isIndianMarketSignal(symbol, exchange, marketType)) {
      const clean = symbol.toUpperCase().trim();
      if (INDIAN_NAME_MAP[clean]) return INDIAN_NAME_MAP[clean];
      const base = clean.replace(/\.(NS|BO)$/, "");
      if (INDIAN_NAME_MAP[base]) return INDIAN_NAME_MAP[base];
      return base;
    }
    return this.resolveCryptoName(symbol);
  }

  /**
   * Formats a raw symbol like "BTCUSDT" -> "BTC/USDT" or "RELIANCE.NS" -> "RELIANCE (NSE)".
   */
  public static formatTradingPair(
    symbol: string,
    marketType?: "crypto" | "indian",
    exchange?: string
  ): string {
    const clean = symbol.toUpperCase().trim();
    if (this.isIndianMarketSignal(symbol, exchange, marketType)) {
      const ex = this.resolveIndianExchange(clean, exchange);
      const base = INDIAN_NAME_MAP[clean] || clean.replace(/\.(NS|BO)$/, "");
      return `${base} (${ex})`;
    }
    const quotes = ["USDT", "USDC", "BUSD", "FDUSD", "USD", "EUR", "BTC", "ETH"];
    for (const q of quotes) {
      if (clean.endsWith(q) && clean.length > q.length) {
        const base = clean.slice(0, -q.length);
        return `${base}/${q}`;
      }
    }
    return clean;
  }

  /**
   * Formats a unix timestamp (seconds or ms) into the exact IST format requested:
   * "YYYY-MM-DD HH:mm:ss IST"
   */
  public static formatSignalTime(timestampSecOrMs: number): string {
    const ms = timestampSecOrMs > 1e11 ? timestampSecOrMs : timestampSecOrMs * 1000;
    const date = new Date(ms);

    // Calculate IST (+05:30)
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(date.getTime() + istOffsetMs);

    const year = istDate.getUTCFullYear();
    const month = String(istDate.getUTCMonth() + 1).padStart(2, "0");
    const day = String(istDate.getUTCDate()).padStart(2, "0");
    const hours = String(istDate.getUTCHours()).padStart(2, "0");
    const minutes = String(istDate.getUTCMinutes()).padStart(2, "0");
    const seconds = String(istDate.getUTCSeconds()).padStart(2, "0");

    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} IST`;
  }

  /**
   * Formats price with thousands separators and appropriate currency (INR for Indian Market, USDT for Crypto).
   */
  public static formatPrice(price: number, isIndian = false): string {
    if (isNaN(price)) return isIndian ? "₹0.00 INR" : "0.00 USDT";
    if (isIndian) {
      const formatted = price.toLocaleString("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      return `₹${formatted} INR`;
    }
    let formatted: string;
    if (price >= 1000) {
      formatted = price.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    } else if (price >= 1) {
      formatted = price.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      });
    } else {
      formatted = price.toLocaleString("en-US", {
        minimumFractionDigits: 4,
        maximumFractionDigits: 8,
      });
    }
    return `${formatted} USDT`;
  }

  /**
   * Formats timeframe standardly: "60" / "1h" -> "1H", "15m" -> "15M", "1d" -> "1D"
   */
  public static formatTimeframe(tf: string): string {
    const lower = (tf || "1H").toLowerCase().trim();
    if (lower === "60" || lower === "1h" || lower === "h") return "1H";
    if (lower === "240" || lower === "4h") return "4H";
    if (lower === "d" || lower === "1d" || lower === "day") return "1D";
    if (lower.endsWith("m")) return lower.toUpperCase();
    return tf.toUpperCase();
  }

  /**
   * Generates the Telegram notification message adhering exactly to the spec in section 1:
   *
   * 🚀 CRYPTO BUY SIGNAL
   *
   * Crypto: Bitcoin
   * Trading Pair: BTC/USDT
   * Signal: BUY 🟢
   * Signal Price: 91,250.50 USDT
   * Timeframe: 1H
   * Signal Time: 2026-11-28 19:30:00 IST
   *
   * Indicator: EMA Cloud + 1H BUY SELL Signal
   */
  public static formatSignalMessage(data: SignalData): string {
    const isBuy = data.signalType === "BUY";
    const isIndian = this.isIndianMarketSignal(data.symbol, data.exchange, data.marketType);
    const signalLabel = isBuy ? "BUY 🟢" : "SELL 🔴";
    const assetName =
      data.cryptoName || this.resolveAssetName(data.symbol, data.marketType, data.exchange);
    const pair = this.formatTradingPair(data.symbol, data.marketType, data.exchange);
    const priceStr = this.formatPrice(data.signalPrice, isIndian);
    const timeframeStr = this.formatTimeframe(data.timeframe);
    const timeStr = this.formatSignalTime(data.candleTime);
    const indicatorStr =
      data.indicatorName ||
      (isIndian ? "Indian Stocks Signal" : "EMA Cloud + 1H BUY SELL Signal");

    if (isIndian) {
      const header = isBuy
        ? "📈 INDIAN MARKET BUY SIGNAL"
        : "📉 INDIAN MARKET SELL SIGNAL";
      const ex = this.resolveIndianExchange(data.symbol, data.exchange);
      return (
        `${header}\n\n` +
        `Stock / Index: ${assetName}\n` +
        `Symbol: ${pair}\n` +
        `Exchange: ${ex}\n` +
        `Signal: ${signalLabel}\n` +
        `Signal Price: ${priceStr}\n` +
        `Timeframe: ${timeframeStr}\n` +
        `Signal Time: ${timeStr}\n\n` +
        `Indicator: ${indicatorStr}`
      );
    }

    const header = isBuy ? "🚀 CRYPTO BUY SIGNAL" : "🔻 CRYPTO SELL SIGNAL";
    return (
      `${header}\n\n` +
      `Crypto: ${assetName}\n` +
      `Trading Pair: ${pair}\n` +
      `Signal: ${signalLabel}\n` +
      `Signal Price: ${priceStr}\n` +
      `Timeframe: ${timeframeStr}\n` +
      `Signal Time: ${timeStr}\n\n` +
      `Indicator: ${indicatorStr}`
    );
  }

  /**
   * Test Telegram connection by calling getMe API.
   */
  public static async testConnection(token: string): Promise<TelegramBotInfo> {
    if (!token || !token.trim()) {
      throw new Error("Telegram Bot Token is required");
    }

    const cleanToken = token.trim();
    const url = `${this.TELEGRAM_API_BASE}/bot${cleanToken}/getMe`;

    try {
      const response = await fetch(url, { method: "GET" });
      const data = (await response.json()) as TelegramApiResponse<TelegramBotInfo>;

      if (!response.ok || !data.ok || !data.result) {
        const errorDesc = data.description || `HTTP ${response.status} ${response.statusText}`;
        throw new Error(`Telegram API Error: ${errorDesc}`);
      }

      return data.result;
    } catch (err: unknown) {
      if (err instanceof Error) {
        throw err;
      }
      throw new Error(String(err));
    }
  }

  /**
   * Send a text message to a Telegram chat.
   */
  public static async sendMessage(
    token: string,
    chatId: string,
    text: string,
    parseMode?: "HTML" | "Markdown" | "MarkdownV2"
  ): Promise<TelegramMessageResult> {
    if (!token || !token.trim()) {
      throw new Error("Telegram Bot Token is required");
    }
    if (!chatId || !chatId.trim()) {
      throw new Error("Telegram Chat ID is required");
    }

    const cleanToken = token.trim();
    const cleanChatId = chatId.trim();
    const url = `${this.TELEGRAM_API_BASE}/bot${cleanToken}/sendMessage`;

    const bodyPayload: Record<string, unknown> = {
      chat_id: cleanChatId,
      text,
    };
    if (parseMode) {
      bodyPayload.parse_mode = parseMode;
    }

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });

      const data = (await response.json()) as TelegramApiResponse<TelegramMessageResult>;

      if (!response.ok || !data.ok || !data.result) {
        const errorDesc = data.description || `HTTP ${response.status}`;
        throw new Error(`Telegram Send Error: ${errorDesc}`);
      }

      return data.result;
    } catch (err: unknown) {
      if (err instanceof Error) {
        throw err;
      }
      throw new Error(String(err));
    }
  }

  /**
   * Send a verified test message to verify that the bot can post to the target chat ID.
   */
  public static async sendTestMessage(
    token: string,
    chatId: string
  ): Promise<{ success: boolean; messageId: number; message: string }> {
    const istTime = this.formatSignalTime(Date.now());
    const testText =
      `🔔 CRYPTO DASHBOARD — TELEGRAM CONNECTION TEST\n\n` +
      `✅ Status: Connected & Operating\n` +
      `⏰ Timestamp: ${istTime}\n\n` +
      `Your TradingView-style Crypto Dashboard is ready to receive real-time BUY & SELL signal notifications.`;

    const result = await this.sendMessage(token, chatId, testText);
    return {
      success: true,
      messageId: result.message_id,
      message: "Test message delivered successfully to Telegram",
    };
  }

  /**
   * Fetches recent updates to discover chat IDs of users/channels interacting with the bot.
   */
  public static async getRecentChats(token: string): Promise<
    { id: string | number; title?: string; username?: string; type: string; firstName?: string }[]
  > {
    if (!token || !token.trim()) return [];
    const url = `${this.TELEGRAM_API_BASE}/bot${token.trim()}/getUpdates`;

    try {
      const response = await fetch(url);
      const data = (await response.json()) as TelegramApiResponse<
        {
          message?: { chat: { id: number; title?: string; username?: string; type: string; first_name?: string } };
          edited_message?: { chat: { id: number; title?: string; username?: string; type: string; first_name?: string } };
          channel_post?: { chat: { id: number; title?: string; username?: string; type: string; first_name?: string } };
          edited_channel_post?: { chat: { id: number; title?: string; username?: string; type: string; first_name?: string } };
          my_chat_member?: { chat: { id: number; title?: string; username?: string; type: string; first_name?: string } };
          callback_query?: { message?: { chat: { id: number; title?: string; username?: string; type: string; first_name?: string } } };
        }[]
      >;

      if (!data.ok || !Array.isArray(data.result)) return [];

      const chatsMap = new Map<
        string,
        { id: string | number; title?: string; username?: string; type: string; firstName?: string }
      >();

      for (const update of data.result) {
        const chat =
          update.message?.chat ||
          update.edited_message?.chat ||
          update.channel_post?.chat ||
          update.edited_channel_post?.chat ||
          update.my_chat_member?.chat ||
          update.callback_query?.message?.chat;
        if (chat) {
          chatsMap.set(String(chat.id), {
            id: chat.id,
            title: chat.title,
            username: chat.username,
            type: chat.type,
            firstName: chat.first_name,
          });
        }
      }

      return Array.from(chatsMap.values());
    } catch {
      return [];
    }
  }
}
