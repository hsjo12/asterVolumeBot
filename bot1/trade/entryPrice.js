import { EMA } from "technicalindicators";

import { getSetup } from "../main/setupManager.js";
import { getC15mKline, getC1hKline } from "../storage/klines.js";
import { getTickSize } from "../storage/symbols.js";
import { getPrecisionFromTick } from "../utils/utils.js";
import { getPriceDeductedBySetUpPercent } from "../utils/positionUtils.js";

const isValidSide = (positionSide) =>
  positionSide === "LONG" || positionSide === "SHORT";

const calculateEMAArray = (data, period) => {
  if (!Array.isArray(data) || data.length < period) return null;
  return EMA.calculate({ period, values: data });
};

const calculateEMA = (data, period) => {
  const arr = calculateEMAArray(data, period);
  return arr && arr.length ? arr.at(-1) : null;
};

const getSafeTickSize = (symbol, price) => {
  const tickSize = getTickSize(symbol);
  if (tickSize) return tickSize;

  const magnitude = Math.max(1e-8, price);
  const exp = Math.floor(Math.log10(magnitude));
  return Math.pow(10, exp - 2);
};

const floorToTick = (price, tickSize) => {
  return Math.floor(price / tickSize + 1e-9) * tickSize;
};

const ceilToTick = (price, tickSize) => {
  return Math.ceil(price / tickSize - 1e-9) * tickSize;
};

const formatTickPrice = (price, tickSize) => {
  const precision = getPrecisionFromTick(tickSize);
  return Number(price.toFixed(precision));
};

const normalizeLimitEntryPrice = ({
  symbol,
  currentPrice,
  positionSide,
  entryPrice,
}) => {
  if (!entryPrice || !currentPrice || !isValidSide(positionSide)) return null;

  const tickSize = getSafeTickSize(symbol, currentPrice);
  let normalized = entryPrice;

  if (positionSide === "LONG") {
    if (normalized >= currentPrice) normalized = currentPrice - tickSize;
    normalized = floorToTick(normalized, tickSize);
    if (normalized >= currentPrice) normalized = floorToTick(currentPrice - tickSize, tickSize);
  } else {
    if (normalized <= currentPrice) normalized = currentPrice + tickSize;
    normalized = ceilToTick(normalized, tickSize);
    if (normalized <= currentPrice) normalized = ceilToTick(currentPrice + tickSize, tickSize);
  }

  if (!Number.isFinite(normalized) || normalized <= 0) return null;
  return formatTickPrice(normalized, tickSize);
};

const getMiddlePrice = (candidates, sortDirection = "asc") => {
  const valid = candidates.filter((value) => value && value > 0);
  if (!valid.length) return null;

  valid.sort((a, b) => (sortDirection === "desc" ? b - a : a - b));
  return valid[Math.floor(valid.length / 2)];
};

const detectPumpingByReturn = (closes, period = 5, thresholdPct = 4.5) => {
  if (!Array.isArray(closes) || closes.length < period + 1) return false;
  const from = closes[closes.length - 1 - period];
  const to = closes.at(-1);
  if (!from || from <= 0) return false;
  return ((to - from) / from) * 100 >= thresholdPct;
};

const detectDumpingByReturn = (closes, period = 5, thresholdPct = 4.5) => {
  if (!Array.isArray(closes) || closes.length < period + 1) return false;
  const from = closes[closes.length - 1 - period];
  const to = closes.at(-1);
  if (!from || from <= 0) return false;
  return ((to - from) / from) * 100 <= -thresholdPct;
};

export const shouldUseMarketEntry = () => {
  const { ENTRY_PRICE_MODE = 0, TARGET_ENTRY_PRICE_PERCENT = 0 } = getSetup();
  return ENTRY_PRICE_MODE === 0 && TARGET_ENTRY_PRICE_PERCENT === 0;
};

export const getEMA7Price1h = ({ symbol, currentPrice, positionSide }) => {
  const c1hKline = getC1hKline(symbol);
  const closes = c1hKline?.closes?.slice(0, -1) ?? [];
  if (closes.length < 7) return null;

  const ema7 = calculateEMA(closes, 7);
  return normalizeLimitEntryPrice({
    symbol,
    currentPrice,
    positionSide,
    entryPrice: ema7,
  });
};

export const getEntryPrice15mLow = (symbol, currentPrice) => {
  const c15mKline = getC15mKline(symbol);
  if (
    !c15mKline?.closes?.length ||
    !c15mKline?.highs?.length ||
    !c15mKline?.lows?.length ||
    !currentPrice
  ) {
    return null;
  }

  const closes = c15mKline.closes.slice(0, -1);
  const highs = c15mKline.highs.slice(0, -1);
  const lows = c15mKline.lows.slice(0, -1);
  if (closes.length < 30) return null;

  const ema7 = calculateEMA(closes, 7);
  const ema20 = calculateEMA(closes, 20);
  if (!ema7 || !ema20) return null;

  const isPumping = detectPumpingByReturn(closes);
  const disparity = ((currentPrice - ema7) / ema7) * 100;
  const lookback = 12;
  const recentHigh = Math.max(...highs.slice(-lookback));
  const recentLow = Math.min(...lows.slice(-lookback));
  const range = recentHigh - recentLow;
  if (!range || range <= 0) return null;

  const fib382 = recentHigh - range * 0.382;
  const fib50 = recentHigh - range * 0.5;
  const fib618 = recentHigh - range * 0.618;
  const recent3Low = Math.min(...lows.slice(-3));

  let entryPrice;
  if (isPumping || disparity > 3) {
    entryPrice = getMiddlePrice([ema20 * 0.999, fib50, fib618, recent3Low], "desc");
  } else if (ema7 > ema20) {
    entryPrice =
      currentPrice >= ema7
        ? getMiddlePrice([ema7 * 0.998, fib382, fib50], "desc")
        : getMiddlePrice([ema20 * 0.999, fib50, recent3Low], "desc");
  } else {
    entryPrice = getMiddlePrice([ema20 * 0.997, fib50, fib618, recent3Low], "desc");
  }

  if (!entryPrice) return null;
  if (entryPrice < currentPrice * 0.94) return null;

  return normalizeLimitEntryPrice({
    symbol,
    currentPrice,
    positionSide: "LONG",
    entryPrice,
  });
};

export const getEntryPrice15mHigh = (symbol, currentPrice) => {
  const c15mKline = getC15mKline(symbol);
  if (
    !c15mKline?.closes?.length ||
    !c15mKline?.highs?.length ||
    !c15mKline?.lows?.length ||
    !currentPrice
  ) {
    return null;
  }

  const closes = c15mKline.closes.slice(0, -1);
  const highs = c15mKline.highs.slice(0, -1);
  const lows = c15mKline.lows.slice(0, -1);
  if (closes.length < 30) return null;

  const ema7 = calculateEMA(closes, 7);
  const ema20 = calculateEMA(closes, 20);
  if (!ema7 || !ema20) return null;

  const isDumping = detectDumpingByReturn(closes);
  const disparity = ((currentPrice - ema7) / ema7) * 100;
  const lookback = 12;
  const recentHigh = Math.max(...highs.slice(-lookback));
  const recentLow = Math.min(...lows.slice(-lookback));
  const range = recentHigh - recentLow;
  if (!range || range <= 0) return null;

  const fib382 = recentLow + range * 0.382;
  const fib50 = recentLow + range * 0.5;
  const fib618 = recentLow + range * 0.618;
  const recent3High = Math.max(...highs.slice(-3));

  let entryPrice;
  if (isDumping || disparity < -3) {
    entryPrice = getMiddlePrice([ema20 * 1.001, fib50, fib618, recent3High]);
  } else if (ema7 < ema20) {
    entryPrice =
      currentPrice <= ema7
        ? getMiddlePrice([ema7 * 1.002, fib382, fib50])
        : getMiddlePrice([ema20 * 1.001, fib50, recent3High]);
  } else {
    entryPrice = getMiddlePrice([ema20 * 1.003, fib50, fib618, recent3High]);
  }

  if (!entryPrice) return null;
  if (entryPrice > currentPrice * 1.06) return null;

  return normalizeLimitEntryPrice({
    symbol,
    currentPrice,
    positionSide: "SHORT",
    entryPrice,
  });
};

export const getEntryPriceByEMA7Sniper = ({
  symbol,
  currentPrice,
  positionSide,
}) => {
  if (!currentPrice || !isValidSide(positionSide)) return null;

  const c15mKline = getC15mKline(symbol);
  const closes = c15mKline?.closes?.slice(0, -1) ?? [];
  if (closes.length < 10) return null;

  const ema7 = calculateEMA(closes, 7);
  if (!ema7) return null;

  let entryPrice;
  if (positionSide === "LONG") {
    entryPrice = ema7 * 1.0015;
    if (currentPrice <= entryPrice) entryPrice = currentPrice * 0.999;
  } else {
    entryPrice = ema7 * 0.9985;
    if (currentPrice >= entryPrice) entryPrice = currentPrice * 1.001;
  }

  return normalizeLimitEntryPrice({
    symbol,
    currentPrice,
    positionSide,
    entryPrice,
  });
};

export function getEntryPrice({ symbol, latestPrice, volumeTrend }) {
  const { ENTRY_PRICE_MODE = 0 } = getSetup();
  let entryPrice = null;

  if (ENTRY_PRICE_MODE === 1) {
    entryPrice = getEMA7Price1h({
      symbol,
      currentPrice: latestPrice,
      positionSide: volumeTrend,
    });
  } else if (ENTRY_PRICE_MODE === 2) {
    if (volumeTrend === "LONG") {
      entryPrice = getEntryPrice15mLow(symbol, latestPrice);
    } else if (volumeTrend === "SHORT") {
      entryPrice = getEntryPrice15mHigh(symbol, latestPrice);
    }
  } else if (ENTRY_PRICE_MODE === 3) {
    entryPrice = getEntryPriceByEMA7Sniper({
      symbol,
      currentPrice: latestPrice,
      positionSide: volumeTrend,
    });
  }

  if (entryPrice == null) {
    entryPrice = getPriceDeductedBySetUpPercent(
      symbol,
      latestPrice,
      volumeTrend,
    );
  }

  return entryPrice;
}
