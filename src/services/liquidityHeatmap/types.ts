export type LiquidityMarketType = "futures" | "spot";

export interface RawOrderBookSnapshot {
  exchange: string;
  symbol: string;
  marketType: LiquidityMarketType;
  timestamp: number; // Unix seconds
  bids: [number, number][]; // [price, quantity]
  asks: [number, number][]; // [price, quantity]
  source: "coinglass_v4" | "binance_depth";
}

export interface LiquidityLevel {
  price: number;
  bidQty: number;
  askQty: number;
  totalQty: number;
  intensity: number; // 0..1 normalized
}

export interface LiquiditySnapshot {
  timestamp: number; // Unix seconds
  priceStep: number;
  totalBidQty: number;
  totalAskQty: number;
  maxLevelQty: number;
  source: "coinglass_v4" | "binance_depth";
  levels: LiquidityLevel[];
}

export interface LiquidityWall {
  price: number;
  side: "bid" | "ask";
  quantity: number;
  intensity: number;
  timestamp: number;
  zoneType: "support" | "resistance";
}

export interface LiquidityMovement {
  price: number;
  side: "bid" | "ask";
  previousQty: number;
  currentQty: number;
  deltaQty: number;
  changeType: "added" | "increased" | "decreased" | "removed";
  timestamp: number;
}

export interface LiquidityHeatmapSettings {
  enabled: boolean;
  exchange: string;
  exchangeMode: "single" | "aggregated";
  symbol: string;
  marketType: LiquidityMarketType;
  timeframe: string;
  unit: "coin" | "usd";
  palette:
    | "aurora"
    | "lava"
    | "afterglow"
    | "ink"
    | "cool"
    | "deep_sea"
    | "grayscale"
    | "viridis"
    | "ocean"
    | "spectrum";
  sensitivity: "high" | "medium" | "low" | "custom";
  intensity: number; // 0.5 .. 3.0 multiplier
  minThreshold: number; // minimum qty filter
  ceiling: number; // 0 = auto max
  screenRangeOnly: boolean;
  showMode: "heatmap" | "profile" | "both";
  style: "classic" | "smooth";
  displayMode: "values" | "cell_values" | "magnifier";
  magnifierSize: "small" | "medium" | "large" | "xl";
  priceStep: number; // 0 = auto
  lookbackHours: number; // 1 .. 168
  showBids: boolean;
  showAsks: boolean;
  showWalls: boolean;
  opacity: number; // 0.1 .. 1.0
  alertThreshold: number; // 0 = disabled
}

export const DEFAULT_LIQUIDITY_SETTINGS: LiquidityHeatmapSettings = {
  enabled: true,
  exchange: "Binance",
  exchangeMode: "single",
  symbol: "",
  marketType: "futures",
  timeframe: "1h",
  unit: "coin",
  palette: "aurora",
  sensitivity: "medium",
  intensity: 1.2,
  minThreshold: 0,
  ceiling: 0,
  screenRangeOnly: false,
  showMode: "both",
  style: "classic",
  displayMode: "magnifier",
  magnifierSize: "medium",
  priceStep: 0,
  lookbackHours: 24,
  showBids: true,
  showAsks: true,
  showWalls: true,
  opacity: 0.78,
  alertThreshold: 0,
};

export interface LiquidityHeatmapResponse {
  exchange: string;
  symbol: string;
  marketType: LiquidityMarketType;
  timeframe: string;
  priceStep: number;
  source: "coinglass_v4" | "binance_depth";
  providerStatus: {
    coinglassConfigured: boolean;
    activeSource: "coinglass_v4" | "binance_depth";
    note: string;
  };
  currentPrice: number | null;
  updatedAt: string;
  snapshots: LiquiditySnapshot[];
  walls: LiquidityWall[];
  movements: LiquidityMovement[];
  maxCellQty: number;
}
