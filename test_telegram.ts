/**
 * Complete test suite for Telegram Crypto BUY/SELL Signal Notifications
 */

import { TelegramService } from "./src/services/telegramService";
import { SignalDeduplicationService } from "./src/services/signalDeduplicationService";
import { SignalNotificationService } from "./src/services/signalNotificationService";

async function runTests() {
  console.log("═══════════════════════════════════════════════════════════════");
  console.log(" Running Telegram Crypto BUY/SELL Signal Test Suite");
  console.log("═══════════════════════════════════════════════════════════════\n");

  SignalDeduplicationService.clear();
  SignalNotificationService.clearHistory();

  let passed = 0;
  let total = 0;

  function assert(condition: boolean, testName: string, details = "") {
    total++;
    if (condition) {
      passed++;
      console.log(`✅ [PASS] ${testName}`);
    } else {
      console.error(`❌ [FAIL] ${testName} ${details ? "- " + details : ""}`);
    }
  }

  // ── Test 1 & 2: Message Formatting Spec Compliance ───────────────────
  console.log("--- 1. Message Formatting Spec Compliance ---");

  const btcBuyMsg = TelegramService.formatSignalMessage({
    symbol: "BTCUSDT",
    signalType: "BUY",
    signalPrice: 91250.50,
    timeframe: "1H",
    candleTime: 1795867200,
    indicatorName: "EMA Cloud + 1H BUY SELL Signal",
  });

  assert(btcBuyMsg.includes("🚀 CRYPTO BUY SIGNAL"), "BUY header matches spec");
  assert(btcBuyMsg.includes("Crypto: Bitcoin"), "Crypto: Bitcoin resolved from BTCUSDT");
  assert(btcBuyMsg.includes("Trading Pair: BTC/USDT"), "Trading Pair: BTC/USDT formatted properly");
  assert(btcBuyMsg.includes("Signal: BUY 🟢"), "Signal: BUY 🟢 matches spec");
  assert(btcBuyMsg.includes("Signal Price: 91,250.50 USDT"), "Signal Price: 91,250.50 USDT formatted with commas");
  assert(btcBuyMsg.includes("Timeframe: 1H"), "Timeframe: 1H matches spec");
  assert(btcBuyMsg.includes("IST"), "Signal Time includes IST timezone");
  assert(btcBuyMsg.includes("Indicator: EMA Cloud + 1H BUY SELL Signal"), "Indicator name matches spec");

  console.log("\nGenerated BUY message preview:\n" + btcBuyMsg + "\n");

  const ethSellMsg = TelegramService.formatSignalMessage({
    symbol: "ETHUSDT",
    signalType: "SELL",
    signalPrice: 3150.25,
    timeframe: "1H",
    candleTime: 1795867200,
    indicatorName: "EMA Cloud + 1H BUY SELL Signal",
  });

  assert(ethSellMsg.includes("🔻 CRYPTO SELL SIGNAL"), "SELL header matches spec");
  assert(ethSellMsg.includes("Crypto: Ethereum"), "Crypto: Ethereum resolved from ETHUSDT");
  assert(ethSellMsg.includes("Trading Pair: ETH/USDT"), "Trading Pair: ETH/USDT formatted properly");
  assert(ethSellMsg.includes("Signal: SELL 🔴"), "Signal: SELL 🔴 matches spec");
  assert(ethSellMsg.includes("Signal Price: 3,150.25 USDT"), "Signal Price: 3,150.25 USDT matches spec");

  console.log("Generated SELL message preview:\n" + ethSellMsg + "\n");

  // ── Test 3: Multi-Crypto Name Resolution ─────────────────────────────
  console.log("--- 2. Multi-Crypto Support ---");
  assert(TelegramService.resolveCryptoName("SOLUSDT") === "Solana", "SOLUSDT -> Solana");
  assert(TelegramService.resolveCryptoName("BNBUSDT") === "BNB", "BNBUSDT -> BNB");
  assert(TelegramService.resolveCryptoName("XRPUSDT") === "XRP", "XRPUSDT -> XRP");
  assert(TelegramService.resolveCryptoName("ADAUSDT") === "Cardano", "ADAUSDT -> Cardano");
  assert(TelegramService.resolveCryptoName("DOGEUSDT") === "Dogecoin", "DOGEUSDT -> Dogecoin");
  assert(TelegramService.formatTradingPair("SOLUSDT") === "SOL/USDT", "SOLUSDT -> SOL/USDT");
  assert(TelegramService.formatTradingPair("BNBUSDT") === "BNB/USDT", "BNBUSDT -> BNB/USDT");

  // ── Test 4: Deduplication Key Generation ─────────────────────────────
  console.log("\n--- 3. Deduplication Logic ---");
  const key1 = SignalDeduplicationService.generateKey({
    exchange: "BINANCE",
    symbol: "BTCUSDT",
    timeframe: "1H",
    indicatorId: "EMA_Cloud",
    signalType: "BUY",
    candleTime: 1795867200,
  });
  const key2 = SignalDeduplicationService.generateKey({
    exchange: "BINANCE",
    symbol: "BTCUSDT",
    timeframe: "1H",
    indicatorId: "EMA_Cloud",
    signalType: "BUY",
    candleTime: 1795867200,
  });
  const keyLaterCandle = SignalDeduplicationService.generateKey({
    exchange: "BINANCE",
    symbol: "BTCUSDT",
    timeframe: "1H",
    indicatorId: "EMA_Cloud",
    signalType: "BUY",
    candleTime: 1795870800,
  });

  assert(key1 === key2, "Same signal & candle yields identical dedupKey");
  assert(key1 !== keyLaterCandle, "New signal on later candle yields distinct dedupKey");

  SignalDeduplicationService.recordSignal({
    key: key1,
    symbol: "BTCUSDT",
    signalType: "BUY",
    timeframe: "1H",
    candleTime: 1795867200,
  });
  assert(SignalDeduplicationService.isDuplicate(key1) === true, "Key is correctly flagged as duplicate after recording");
  assert(SignalDeduplicationService.isDuplicate(keyLaterCandle) === false, "Later candle is NOT flagged as duplicate");

  // ── Test 5: Process Signal with Duplicate Prevention ─────────────────
  console.log("\n--- 4. Signal Processing & Duplicate Prevention ---");
  const dupResult = await SignalNotificationService.processSignal({
    symbol: "BTCUSDT",
    signalType: "BUY",
    signalPrice: 91250.50,
    timeframe: "1H",
    candleTime: 1795867200,
    indicatorName: "EMA_Cloud",
  });
  assert(dupResult.status === "duplicate", "Service rejects duplicate signal with status 'duplicate'");

  // ── Test 6: Disabled Notifications ───────────────────────────────────
  console.log("\n--- 5. Feature Toggles ---");
  SignalNotificationService.updateConfig({ enabled: false });
  const disabledResult = await SignalNotificationService.processSignal({
    symbol: "ETHUSDT",
    signalType: "SELL",
    signalPrice: 3150.25,
    timeframe: "1H",
    candleTime: 1795870800,
    indicatorName: "EMA_Cloud",
  });
  assert(disabledResult.status === "disabled", "Notifications blocked when enabled = false");

  // Re-enable globally, but disable BUY
  SignalNotificationService.updateConfig({ enabled: true, buyEnabled: false, sellEnabled: true });
  const buyDisabledResult = await SignalNotificationService.processSignal({
    symbol: "SOLUSDT",
    signalType: "BUY",
    signalPrice: 215.50,
    timeframe: "1H",
    candleTime: 1795870800,
    indicatorName: "EMA_Cloud",
  });
  assert(buyDisabledResult.status === "disabled", "BUY blocked when buyEnabled = false");

  // Re-enable both
  SignalNotificationService.updateConfig({ enabled: true, buyEnabled: true, sellEnabled: true });

  // ── Test 7: Missing Token & Chat ID Handling ─────────────────────────
  console.log("\n--- 6. Missing Credentials Error Handling ---");
  SignalNotificationService.updateConfig({ botToken: "", chatId: "" });
  const noTokenResult = await SignalNotificationService.processSignal({
    symbol: "BTCUSDT",
    signalType: "BUY",
    signalPrice: 91250.50,
    timeframe: "1H",
    candleTime: 1795874400,
    indicatorName: "EMA_Cloud",
  });
  assert(noTokenResult.status === "failed", "Fails gracefully when bot token is missing");
  assert(noTokenResult.message.includes("Token"), "Error message mentions token");

  // ── Test 8: Notification History ─────────────────────────────────────
  console.log("\n--- 7. History Audit Log ---");
  const history = SignalNotificationService.getHistory();
  assert(history.length >= 2, "History tracks events with status and details");
  const historyItem = history[0];
  assert(historyItem.crypto !== undefined, "History item has crypto name");
  assert(historyItem.tradingPair !== undefined, "History item has tradingPair");
  assert(historyItem.deliveryStatus !== undefined, "History item has deliveryStatus");

  // Restore real config
  SignalNotificationService.updateConfig({
    botToken: "8507471476:AAHkLlfP4uZ8DwNsoffhDPQsfh61QoX9aZc",
    chatId: "@officialproduct_bot",
    enabled: true,
    buyEnabled: true,
    sellEnabled: true,
  });

  console.log("\n═══════════════════════════════════════════════════════════════");
  console.log(` Results: ${passed} / ${total} tests passed (${Math.round((passed / total) * 100)}%)`);
  console.log("═══════════════════════════════════════════════════════════════\n");
}

runTests().catch(console.error);
