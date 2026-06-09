import { delay, safeRequest } from "../utils.js";
import { getSetup } from "../../main/setupManager.js";
import { cancelOrder, createOrder, fetchOpenOrders } from "./orders.js";

/*

TP/SL 주문, 주문 취소, 미체결 주문 조회 등 일반 주문 전용 API 함수 모음

*/

// TP/SL 주문 (조건부 주문)
const _sendAlgoOrder = async (params) => {
  return safeRequest(async () => {
    return await createOrder(params);
  });
};

const isClosePosition = (value) => value === true || value === "true";
const getAlgoOrderType = (order) => order.orderType ?? order.type;
const CONDITIONAL_ORDER_TYPES = new Set([
  "STOP",
  "STOP_MARKET",
  "TAKE_PROFIT",
  "TAKE_PROFIT_MARKET",
  "TRAILING_STOP_MARKET",
]);

export const fullCloseAlgo = async ({ symbol, side, type, triggerPrice }) => {
  const params = {
    symbol,
    side,
    type,
    stopPrice: triggerPrice,
    closePosition: "true", // 전량 청산 강제
  };
  return await _sendAlgoOrder(params);
};

export const partialCloseAlgo = async ({
  symbol,
  side,
  type,
  triggerPrice,
  quantity,
}) => {
  if (!quantity) throw new Error("분할 청산에는 quantity가 필수입니다.");

  const params = {
    symbol,
    side,
    type,
    stopPrice: triggerPrice,
    quantity: quantity.toString(),
    reduceOnly: "true", // 역포지션 방지 강제
  };
  return await _sendAlgoOrder(params);
};

export const algoOrder = async ({
  symbol,
  side,
  type,
  triggerPrice,
  closePosition = true,
}) => {
  return safeRequest(async () => {
    const params = {
      symbol,
      side,
      type,
      stopPrice: triggerPrice,
      closePosition: closePosition.toString(),
    };
    return await createOrder(params);
  });
};

// 특정 TP/SL 주문 취소
export const cancelAlgoStopLoss = async (
  _symbol,
  _positionSide,
  _openAlgoTpSlOrders,
) => {
  const ordersToCancel = (_openAlgoTpSlOrders || []).filter(
    (o) =>
      o.symbol === _symbol &&
      (getAlgoOrderType(o) === "STOP" ||
        getAlgoOrderType(o) === "STOP_MARKET") &&
      isClosePosition(o.closePosition) &&
      (!_positionSide ||
        (o.side === "SELL" && _positionSide === "LONG") ||
        (o.side === "BUY" && _positionSide === "SHORT")),
  );

  for (const order of ordersToCancel) {
    await safeRequest(async () => {
      await cancelOrder({ symbol: order.symbol, orderId: order.orderId });
      console.log(`SL 취소 완료 (orderId: ${order.orderId})`);
    });
    // rate limit 보호
    await delay(5000);
  }
};

// 특정 TP/SL 주문 조회
export const getOpenAlgoTpSlOrders = async ({
  symbol,
  algoType,
  algoId,
} = {}) => {
  return safeRequest(async () => {
    const { EXCLUDED_COIN_LIST = [] } = getSetup();
    const res = await fetchOpenOrders(symbol);
    return (res || []).filter((o) => {
      const orderType = getAlgoOrderType(o);
      return (
        CONDITIONAL_ORDER_TYPES.has(orderType) &&
        !EXCLUDED_COIN_LIST.includes(o.symbol) &&
        (!algoId || String(o.orderId) === String(algoId)) &&
        (!algoType || orderType === algoType)
      );
    });
  });
};
