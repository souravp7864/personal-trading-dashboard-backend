export type IndianExchange = "NSE" | "BSE" | "INDEX" | "FUTURES";

export interface IndianSymbolInfo {
  symbol: string;
  name: string;
  exchange: IndianExchange;
  baseAsset: string;
  quoteAsset: string;
}

export const DEFAULT_INDIAN_INDICES: IndianSymbolInfo[] = [
  { symbol: "^NSEI", name: "NIFTY 50 Index", exchange: "INDEX", baseAsset: "NIFTY 50", quoteAsset: "INR" },
  { symbol: "^NSEBANK", name: "BANK NIFTY Index", exchange: "INDEX", baseAsset: "BANK NIFTY", quoteAsset: "INR" },
  { symbol: "^BSESN", name: "BSE SENSEX Index", exchange: "INDEX", baseAsset: "SENSEX", quoteAsset: "INR" },
  { symbol: "^CNXIT", name: "NIFTY IT Index", exchange: "INDEX", baseAsset: "NIFTY IT", quoteAsset: "INR" },
  { symbol: "NIFTY_FIN_SERVICE.NS", name: "NIFTY Financial Services", exchange: "INDEX", baseAsset: "FINNIFTY", quoteAsset: "INR" },
  { symbol: "NIFTY_MIDCAP_100.NS", name: "NIFTY Midcap 100", exchange: "INDEX", baseAsset: "MIDCPNIFTY", quoteAsset: "INR" },
];

export const DEFAULT_INDIAN_FUTURES: IndianSymbolInfo[] = [
  { symbol: "NIFTY1!", name: "NIFTY 50 Futures (Underlying Index)", exchange: "FUTURES", baseAsset: "NIFTY1!", quoteAsset: "INR" },
  { symbol: "BANKNIFTY1!", name: "BANK NIFTY Futures (Underlying Index)", exchange: "FUTURES", baseAsset: "BANKNIFTY1!", quoteAsset: "INR" },
  { symbol: "FINNIFTY1!", name: "FINNIFTY Futures (Underlying Index)", exchange: "FUTURES", baseAsset: "FINNIFTY1!", quoteAsset: "INR" },
  { symbol: "MIDCPNIFTY1!", name: "MIDCPNIFTY Futures (Underlying Index)", exchange: "FUTURES", baseAsset: "MIDCPNIFTY1!", quoteAsset: "INR" },
  { symbol: "CRUDEOIL1!", name: "Crude Oil Futures - MCX (INR via CL=F × USDINR)", exchange: "FUTURES", baseAsset: "CRUDEOIL1!", quoteAsset: "INR" },
  { symbol: "NATURALGAS1!", name: "Natural Gas Futures - MCX (INR via NG=F × USDINR)", exchange: "FUTURES", baseAsset: "NATURALGAS1!", quoteAsset: "INR" },
  { symbol: "RELIANCE1!", name: "Reliance Futures (Underlying NSE)", exchange: "FUTURES", baseAsset: "RELIANCE1!", quoteAsset: "INR" },
  { symbol: "TCS1!", name: "TCS Futures (Underlying NSE)", exchange: "FUTURES", baseAsset: "TCS1!", quoteAsset: "INR" },
  { symbol: "INFY1!", name: "Infosys Futures (Underlying NSE)", exchange: "FUTURES", baseAsset: "INFY1!", quoteAsset: "INR" },
  { symbol: "HDFCBANK1!", name: "HDFC Bank Futures (Underlying NSE)", exchange: "FUTURES", baseAsset: "HDFCBANK1!", quoteAsset: "INR" },
  { symbol: "ICICIBANK1!", name: "ICICI Bank Futures (Underlying NSE)", exchange: "FUTURES", baseAsset: "ICICIBANK1!", quoteAsset: "INR" },
  { symbol: "SBIN1!", name: "SBI Futures (Underlying NSE)", exchange: "FUTURES", baseAsset: "SBIN1!", quoteAsset: "INR" },
];

export const CURATED_INDIAN_STOCKS: IndianSymbolInfo[] = [
  ...DEFAULT_INDIAN_INDICES,
  ...DEFAULT_INDIAN_FUTURES,
  // NSE Stocks
  { symbol: "RELIANCE.NS", name: "Reliance Industries Ltd", exchange: "NSE", baseAsset: "RELIANCE", quoteAsset: "INR" },
  { symbol: "TCS.NS", name: "Tata Consultancy Services Ltd", exchange: "NSE", baseAsset: "TCS", quoteAsset: "INR" },
  { symbol: "INFY.NS", name: "Infosys Ltd", exchange: "NSE", baseAsset: "INFY", quoteAsset: "INR" },
  { symbol: "HDFCBANK.NS", name: "HDFC Bank Ltd", exchange: "NSE", baseAsset: "HDFCBANK", quoteAsset: "INR" },
  { symbol: "ICICIBANK.NS", name: "ICICI Bank Ltd", exchange: "NSE", baseAsset: "ICICIBANK", quoteAsset: "INR" },
  { symbol: "SBIN.NS", name: "State Bank of India", exchange: "NSE", baseAsset: "SBIN", quoteAsset: "INR" },
  { symbol: "BHARTIARTL.NS", name: "Bharti Airtel Ltd", exchange: "NSE", baseAsset: "BHARTIARTL", quoteAsset: "INR" },
  { symbol: "ITC.NS", name: "ITC Ltd", exchange: "NSE", baseAsset: "ITC", quoteAsset: "INR" },
  { symbol: "LT.NS", name: "Larsen & Toubro Ltd", exchange: "NSE", baseAsset: "LT", quoteAsset: "INR" },
  { symbol: "AXISBANK.NS", name: "Axis Bank Ltd", exchange: "NSE", baseAsset: "AXISBANK", quoteAsset: "INR" },
  { symbol: "KOTAKBANK.NS", name: "Kotak Mahindra Bank Ltd", exchange: "NSE", baseAsset: "KOTAKBANK", quoteAsset: "INR" },
  { symbol: "HINDUNILVR.NS", name: "Hindustan Unilever Ltd", exchange: "NSE", baseAsset: "HINDUNILVR", quoteAsset: "INR" },
  { symbol: "TATAMOTORS.NS", name: "Tata Motors Ltd", exchange: "NSE", baseAsset: "TATAMOTORS", quoteAsset: "INR" },
  { symbol: "TATASTEEL.NS", name: "Tata Steel Ltd", exchange: "NSE", baseAsset: "TATASTEEL", quoteAsset: "INR" },
  { symbol: "WIPRO.NS", name: "Wipro Ltd", exchange: "NSE", baseAsset: "WIPRO", quoteAsset: "INR" },
  { symbol: "MARUTI.NS", name: "Maruti Suzuki India Ltd", exchange: "NSE", baseAsset: "MARUTI", quoteAsset: "INR" },
  { symbol: "BAJFINANCE.NS", name: "Bajaj Finance Ltd", exchange: "NSE", baseAsset: "BAJFINANCE", quoteAsset: "INR" },
  { symbol: "SUNPHARMA.NS", name: "Sun Pharmaceutical Industries", exchange: "NSE", baseAsset: "SUNPHARMA", quoteAsset: "INR" },
  { symbol: "ADANIENT.NS", name: "Adani Enterprises Ltd", exchange: "NSE", baseAsset: "ADANIENT", quoteAsset: "INR" },
  { symbol: "ASIANPAINT.NS", name: "Asian Paints Ltd", exchange: "NSE", baseAsset: "ASIANPAINT", quoteAsset: "INR" },
  // BSE Stocks
  { symbol: "RELIANCE.BO", name: "Reliance Industries Ltd (BSE)", exchange: "BSE", baseAsset: "RELIANCE", quoteAsset: "INR" },
  { symbol: "TCS.BO", name: "Tata Consultancy Services (BSE)", exchange: "BSE", baseAsset: "TCS", quoteAsset: "INR" },
  { symbol: "INFY.BO", name: "Infosys Ltd (BSE)", exchange: "BSE", baseAsset: "INFY", quoteAsset: "INR" },
  { symbol: "HDFCBANK.BO", name: "HDFC Bank Ltd (BSE)", exchange: "BSE", baseAsset: "HDFCBANK", quoteAsset: "INR" },
  { symbol: "ICICIBANK.BO", name: "ICICI Bank Ltd (BSE)", exchange: "BSE", baseAsset: "ICICIBANK", quoteAsset: "INR" },
  { symbol: "SBIN.BO", name: "State Bank of India (BSE)", exchange: "BSE", baseAsset: "SBIN", quoteAsset: "INR" },
  { symbol: "ITC.BO", name: "ITC Ltd (BSE)", exchange: "BSE", baseAsset: "ITC", quoteAsset: "INR" },
  { symbol: "LT.BO", name: "Larsen & Toubro Ltd (BSE)", exchange: "BSE", baseAsset: "LT", quoteAsset: "INR" },
  { symbol: "TATAMOTORS.BO", name: "Tata Motors Ltd (BSE)", exchange: "BSE", baseAsset: "TATAMOTORS", quoteAsset: "INR" },
  { symbol: "WIPRO.BO", name: "Wipro Ltd (BSE)", exchange: "BSE", baseAsset: "WIPRO", quoteAsset: "INR" },
];

const INDIAN_INDEX_SET = new Set([
  "^NSEI",
  "^NSEBANK",
  "^BSESN",
  "^CNXIT",
  "^CRSLDX",
  "NIFTY_FIN_SERVICE.NS",
  "NIFTY_MIDCAP_100.NS",
]);

const FUTURES_UNDERLYING_MAP: Record<string, string> = {
  "NIFTY1!": "^NSEI",
  "BANKNIFTY1!": "^NSEBANK",
  "FINNIFTY1!": "NIFTY_FIN_SERVICE.NS",
  "MIDCPNIFTY1!": "NIFTY_MIDCAP_100.NS",
  "CRUDEOIL1!": "CL=F",
  "NATURALGAS1!": "NG=F",
};

export function isIndianSymbol(symbol: string): boolean {
  const upper = symbol.trim().toUpperCase();
  if (INDIAN_INDEX_SET.has(upper)) return true;
  if (upper.endsWith("1!") || upper.endsWith("2!")) return true;
  return upper.endsWith(".NS") || upper.endsWith(".BO");
}

export function resolveIndianYahooTicker(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (FUTURES_UNDERLYING_MAP[upper]) return FUTURES_UNDERLYING_MAP[upper];
  if (upper.endsWith("1!") || upper.endsWith("2!")) {
    const base = upper.slice(0, -2);
    return `${base}.NS`;
  }
  return upper;
}

export function normalizeIndianSymbol(
  raw: string,
  exchange: "NSE" | "BSE" | "FUTURES" = "NSE"
): string {
  const upper = raw.trim().toUpperCase().replace(/[^A-Z0-9.^&!-]/g, "");
  if (!upper) return "RELIANCE.NS";
  if (upper === "NIFTY" || upper === "NIFTY50" || upper === "NSEI") return "^NSEI";
  if (upper === "BANKNIFTY" || upper === "NSEBANK") return "^NSEBANK";
  if (upper === "SENSEX" || upper === "BSESN") return "^BSESN";
  if (upper === "CRUDEOIL" || upper === "CRUDE" || upper === "CL=F") return "CRUDEOIL1!";
  if (upper === "NATURALGAS" || upper === "NATGAS" || upper === "NG=F") return "NATURALGAS1!";
  if (isIndianSymbol(upper)) return upper;
  if (exchange === "FUTURES") return `${upper}1!`;
  return `${upper}.${exchange === "BSE" ? "BO" : "NS"}`;
}

// ── Full NSE Listed Equities Cache (EQUITY_L.csv) ──────────────────────
let nseAllEquitiesCache: IndianSymbolInfo[] = [];
let nseEquitiesFetchedAt = 0;
let nseEquitiesInflight: Promise<IndianSymbolInfo[]> | null = null;
const NSE_EQUITIES_TTL_MS = 6 * 60 * 60_000; // 6 hours

async function loadAllNseEquities(): Promise<IndianSymbolInfo[]> {
  if (
    nseAllEquitiesCache.length > 0 &&
    Date.now() - nseEquitiesFetchedAt < NSE_EQUITIES_TTL_MS
  ) {
    return nseAllEquitiesCache;
  }
  if (nseEquitiesInflight) return nseEquitiesInflight;

  nseEquitiesInflight = (async () => {
    const urls = [
      "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
      "https://archives.nseindia.com/content/equities/EQUITY_L.csv",
    ];
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(8000),
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Accept: "text/csv,*/*",
          },
        });
        if (!res.ok) continue;
        const text = await res.text();
        const lines = text.split(/\r?\n/);
        const parsed: IndianSymbolInfo[] = [];
        for (let i = 1; i < lines.length; i++) {
          const line = lines[i].trim();
          if (!line) continue;
          const parts = line.split(",");
          const sym = (parts[0] || "").trim().toUpperCase();
          const name = (parts[1] || sym).trim();
          if (!sym || !/^[A-Z0-9&-]+$/.test(sym)) continue;
          parsed.push({
            symbol: `${sym}.NS`,
            name,
            exchange: "NSE",
            baseAsset: sym,
            quoteAsset: "INR",
          });
        }
        if (parsed.length > 100) {
          nseAllEquitiesCache = parsed;
          nseEquitiesFetchedAt = Date.now();
          return parsed;
        }
      } catch {
        /* try next mirror */
      }
    }
    return nseAllEquitiesCache;
  })().finally(() => {
    nseEquitiesInflight = null;
  });

  return nseEquitiesInflight;
}

const searchCache = new Map<string, { data: IndianSymbolInfo[]; ts: number }>();

export async function searchIndianSymbols(
  query: string,
  exchangeFilter: "ALL" | "NSE" | "BSE" | "FUTURES" = "ALL"
): Promise<IndianSymbolInfo[]> {
  const q = query.trim().toUpperCase();
  const nseEquities = await loadAllNseEquities();

  const matchesExchange = (item: IndianSymbolInfo) => {
    if (exchangeFilter === "ALL") return true;
    if (exchangeFilter === "NSE") return item.exchange === "NSE" || item.exchange === "INDEX";
    return item.exchange === exchangeFilter;
  };

  const mergedPool = new Map<string, IndianSymbolInfo>();
  for (const item of CURATED_INDIAN_STOCKS) {
    mergedPool.set(item.symbol, item);
  }
  for (const item of nseEquities) {
    if (!mergedPool.has(item.symbol)) {
      mergedPool.set(item.symbol, item);
    }
    // Also expose continuous futures alias (<SYMBOL>1!) in FUTURES search
    if (exchangeFilter === "FUTURES" && q) {
      const futSym = `${item.baseAsset}1!`;
      if (!mergedPool.has(futSym)) {
        mergedPool.set(futSym, {
          symbol: futSym,
          name: `${item.name} Futures (Underlying NSE)`,
          exchange: "FUTURES",
          baseAsset: futSym,
          quoteAsset: "INR",
        });
      }
    }
  }

  const localMatches = Array.from(mergedPool.values())
    .filter((item) => {
      if (!matchesExchange(item)) return false;
      if (!q) return true;
      return (
        item.symbol.toUpperCase().includes(q) ||
        item.name.toUpperCase().includes(q) ||
        item.baseAsset.toUpperCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (!q) return 0;
      const aExact = a.baseAsset === q || a.symbol === q ? 0 : 1;
      const bExact = b.baseAsset === q || b.symbol === q ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aStarts = a.baseAsset.startsWith(q) ? 0 : 1;
      const bStarts = b.baseAsset.startsWith(q) ? 0 : 1;
      return aStarts - bStarts;
    })
    .slice(0, 100);

  if (!q || q.length < 2 || exchangeFilter === "FUTURES") {
    return localMatches;
  }

  const cacheKey = `${q}:${exchangeFilter}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 5 * 60_000) {
    return cached.data;
  }

  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      query.trim()
    )}&quotesCount=15&newsCount=0`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(5000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json",
      },
    });
    if (res.ok) {
      const json = (await res.json()) as {
        quotes?: { symbol?: string; shortname?: string; longname?: string }[];
      };
      const merged = new Map<string, IndianSymbolInfo>();
      for (const item of localMatches) {
        merged.set(item.symbol, item);
      }
      for (const quote of json.quotes || []) {
        const sym = (quote.symbol || "").toUpperCase();
        if (!isIndianSymbol(sym)) continue;
        const ex: IndianExchange = INDIAN_INDEX_SET.has(sym)
          ? "INDEX"
          : sym.endsWith(".BO")
            ? "BSE"
            : "NSE";
        const info: IndianSymbolInfo = {
          symbol: sym,
          name: quote.longname || quote.shortname || sym,
          exchange: ex,
          baseAsset: sym.replace(/\.(NS|BO)$/i, ""),
          quoteAsset: "INR",
        };
        if (matchesExchange(info) && !merged.has(sym)) {
          merged.set(sym, info);
        }
      }
      const list = Array.from(merged.values()).slice(0, 100);
      searchCache.set(cacheKey, { data: list, ts: Date.now() });
      return list;
    }
  } catch {
    /* fallback to local/NSE CSV matches */
  }

  return localMatches;
}
