import { delay, safeRequest } from "../utils.js";
import { requestAsterV3 } from "./request.js";

export const createOrder = async ({
  symbol,
  side,
  type,
  quantity,
  price,
  timeInForce = "GTC",
  reduceOnly = false,
  stopPrice,
  closePosition = false,
  workingType = "CONTRACT_PRICE",
}) => {
  return safeRequest(async () => {
    const params = { symbol, side, type };

    if (quantity) params.quantity = quantity.toString();

    if (type === "LIMIT") {
      if (!price) throw new Error("LIMIT 주문에는 price가 필요합니다.");
      params.price = price.toString();
      params.timeInForce = timeInForce;
    }

    if (reduceOnly) params.reduceOnly = "true";

    if (stopPrice) {
      params.stopPrice = stopPrice.toString();
      params.workingType = workingType;
    }

    if (closePosition) params.closePosition = closePosition.toString();

    const response = await requestAsterV3("/fapi/v3/order", "POST", params);
    const qtyText = quantity == null ? "closePosition" : quantity;

    return response;
  });
};

export const createTakeProfitOrder = async ({
  symbol,
  side,
  tpPrice,
  quantity = null,
  closePosition = true,
}) => {
  return createOrder({
    symbol,
    side,
    type: "TAKE_PROFIT_MARKET",
    stopPrice: tpPrice,
    quantity,
    closePosition,
    reduceOnly: !closePosition,
  });
};

export const createStopLossOrder = async ({
  symbol,
  side,
  stopPrice,
  quantity = null,
  closePosition = true,
}) => {
  return createOrder({
    symbol,
    side,
    type: "STOP_MARKET",
    stopPrice,
    quantity,
    closePosition,
    reduceOnly: !closePosition,
  });
};

export const cancelOrder = async ({ symbol, orderId, action = "" }) => {
  return safeRequest(async () => {
    if (!orderId) {
      throw new Error("취소할 주문의 orderId가 필요합니다.");
    }

    const response = await requestAsterV3("/fapi/v3/order", "DELETE", {
      symbol,
      orderId: orderId.toString(),
    });
    const actionText = action ? `${action} ` : "";
    console.log(`${actionText}주문 취소 완료 [${symbol} - ID: ${orderId}]`);
    return response;
  });
};

export const cancelAllOpenOrders = async ({ symbol }) => {
  return safeRequest(async () => {
    if (!symbol) throw new Error("일괄 취소에는 symbol이 필요합니다.");

    const response = await requestAsterV3("/fapi/v3/allOpenOrders", "DELETE", {
      symbol,
    });
    console.log(`[${symbol}] 모든 미체결 주문 취소 완료`);
    return response;
  });
};

export const fetchOpenOrders = async (symbol = null) => {
  const params = symbol ? { symbol } : {};
  return safeRequest(() =>
    requestAsterV3("/fapi/v3/openOrders", "GET", params),
  );
};

export const placeMultipleOrders = async (orders) => {
  const orderList = typeof orders === "string" ? JSON.parse(orders) : orders;
  const results = [];

  for (let i = 0; i < orderList.length; i += 5) {
    const chunk = orderList.slice(i, i + 5);
    const res = await safeRequest(async () =>
      requestAsterV3("/fapi/v3/batchOrders", "POST", {
        batchOrders: JSON.stringify(chunk),
      }),
    );
    results.push(...(res ?? []));
    if (i + 5 < orderList.length) await delay(300);
  }

  return results;
};

export const cancelStopLossOrders = async ({ symbol, openOrders }) => {
  const stopLossOrdersToCancel = (openOrders || []).filter(
    (o) =>
      o.symbol === symbol &&
      ["STOP", "STOP_MARKET", "TRAILING_STOP_MARKET"].includes(o.type) &&
      (o.closePosition === true || o.closePosition === "true"),
  );

  for (const order of stopLossOrdersToCancel) {
    await cancelOrder({ symbol, orderId: order.orderId, action: "SL" });
    await delay(1000);
  }
};

export const cancelTakeProfitOrders = async ({ symbol, openOrders }) => {
  const takeProfitOrdersToCancel = (openOrders || []).filter(
    (o) =>
      o.symbol === symbol &&
      ["TAKE_PROFIT", "TAKE_PROFIT_MARKET", "TRAILING_STOP_MARKET"].includes(
        o.type,
      ) &&
      (o.closePosition === true || o.closePosition === "true"),
  );

  for (const order of takeProfitOrdersToCancel) {
    await cancelOrder({ symbol, orderId: order.orderId, action: "TP" });
    await delay(1000);
  }
};
