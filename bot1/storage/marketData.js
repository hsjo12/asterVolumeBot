const depthBySymbol = new Map();
const DEPTH_CACHE_MAX_AGE_MS = 1000;

const normalizeSymbol = (symbol) => String(symbol || "").toUpperCase();

export function setDepth(symbol, data) {
  const normalized = normalizeSymbol(symbol);
  if (!normalized) return;

  const bids = (data.bids || [])
    .map(([price, qty]) => [Number(price), Number(qty)])
    .filter(([price, qty]) => Number.isFinite(price) && Number.isFinite(qty));
  const asks = (data.asks || [])
    .map(([price, qty]) => [Number(price), Number(qty)])
    .filter(([price, qty]) => Number.isFinite(price) && Number.isFinite(qty));

  if (!bids.length || !asks.length) return;

  depthBySymbol.set(normalized, {
    bids,
    asks,
    updatedAt: Date.now(),
  });
}

export function getDepth(symbol) {
  const depth = depthBySymbol.get(normalizeSymbol(symbol));
  if (!depth) return null;

  if (Date.now() - depth.updatedAt > DEPTH_CACHE_MAX_AGE_MS) {
    return null;
  }

  return depth;
}

export function clearMarketData(symbol) {
  const normalized = normalizeSymbol(symbol);
  depthBySymbol.delete(normalized);
}

export function clearAllMarketData() {
  depthBySymbol.clear();
}

export function estimateDepthAveragePrice(symbol, positionSide, quantity) {
  const depth = getDepth(symbol);
  const targetQty = Math.abs(Number(quantity));
  if (!depth || !Number.isFinite(targetQty) || targetQty <= 0) return null;

  const levels = positionSide === "LONG" ? depth.bids : depth.asks;
  let remaining = targetQty;
  let filledQty = 0;
  let notional = 0;

  for (const [price, levelQty] of levels) {
    if (remaining <= 0) break;
    const takeQty = Math.min(remaining, levelQty);
    filledQty += takeQty;
    notional += takeQty * price;
    remaining -= takeQty;
  }

  if (filledQty <= 0 || remaining > 0) return null;

  return notional / filledQty;
}

export function getEstimatedClosePrice(symbol, positionSide, quantity) {
  const depthEstimate = estimateDepthAveragePrice(symbol, positionSide, quantity);
  if (depthEstimate != null) return depthEstimate;

  return null;
}

export function getDepthClosePlan(
  symbol,
  positionSide,
  positionAmt,
  isAveragePriceAccepted,
) {
  const depth = getDepth(symbol);
  const rawPositionAmt = Number(positionAmt);
  const targetQty = Math.abs(rawPositionAmt);
  if (
    !depth ||
    !Number.isFinite(targetQty) ||
    targetQty <= 0 ||
    typeof isAveragePriceAccepted !== "function"
  ) {
    return null;
  }

  const levels = positionSide === "LONG" ? depth.bids : depth.asks;
  const sign = rawPositionAmt < 0 ? -1 : 1;
  let remaining = targetQty;
  let closeQty = 0;
  let notional = 0;
  let acceptedQty = 0;
  let acceptedAveragePrice = null;

  for (const [price, levelQty] of levels) {
    if (remaining <= 0) break;

    const takeQty = Math.min(remaining, levelQty);
    closeQty += takeQty;
    notional += takeQty * price;
    remaining -= takeQty;

    const averagePrice = notional / closeQty;
    if (isAveragePriceAccepted(averagePrice, closeQty)) {
      acceptedQty = closeQty;
      acceptedAveragePrice = averagePrice;
    } else {
      break;
    }
  }

  if (acceptedQty <= 0 || acceptedAveragePrice == null) return null;

  return {
    positionAmt: acceptedQty * sign,
    averagePrice: acceptedAveragePrice,
    isFullClose: acceptedQty >= targetQty,
  };
}

export function getDepthClosePlanByPnl({
  symbol,
  positionSide,
  positionAmt,
  entryPrice,
  initialMargin,
  threshold,
  calculatePnlAndPercentage,
}) {
  if (typeof calculatePnlAndPercentage !== "function") return null;

  let acceptedPnl = null;
  const absPositionAmt = Math.abs(Number(positionAmt));
  if (!Number.isFinite(absPositionAmt) || absPositionAmt <= 0) return null;

  const plan = getDepthClosePlan(
    symbol,
    positionSide,
    positionAmt,
    (averagePrice, closeQty) => {
      const closePositionAmt = positionAmt < 0 ? -closeQty : closeQty;
      const closeInitialMargin = initialMargin * (closeQty / absPositionAmt);
      const result = calculatePnlAndPercentage(
        symbol,
        closePositionAmt,
        entryPrice,
        averagePrice,
        positionSide,
        closeInitialMargin,
      );

      if (result.pnlPercent < threshold) return false;

      acceptedPnl = result;
      return true;
    },
  );

  if (!plan) return null;

  return {
    ...plan,
    pnl: acceptedPnl,
  };
}
