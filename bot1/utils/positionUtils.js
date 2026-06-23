import axios from "axios";
import { client } from "./client.js";

import { getLeverage, getTickSize } from "../storage/symbols.js";
import {
  clearOpenOrder,
  clearPosition,
  getFutureUSDTBalance,
  hasOpenOrder,
  hasPosition,
  setOpenOrders,
} from "../storage/userState.js";
import {
  clearTradeHistoryBySymbol,
  getPartialTradeHistory,
  updatePartialSellInfo,
} from "../storage/tradeHistory.js";
import {
  canAttemptOrder,
  checkMaximumPosition,
  checkMinNotionalValue,
  computePositionAmount,
  getKstTimeText,
  getPrecisionFromTick,
  withTradeSafeGuard,
} from "./utils.js";

import { fetchAndUpdateUserAvailableUSDT } from "./fetchUserInfo.js";
import {
  algoOrder,
  cancelAlgoStopLoss,
  getOpenAlgoTpSlOrders,
} from "./client/algoOrders.js";

import { getSetup } from "../main/setupManager.js";

let isMarginSetUp = {};
let isLeverageSetUp = {};
let lotSizeBySymbol = {};
let maxQtyBySymbol = {};

// ------------------ UTILS ------------------
const getAlgoOrderTriggerPrice = (order) => {
  const value =
    order?.triggerPrice ??
    order?.stopPrice ??
    order?.tp ??
    order?.price ??
    order?.p;

  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : null;
};

const isOrderWouldImmediatelyTriggerError = (error) => {
  const code = error?.response?.data?.code;
  const msg = error?.response?.data?.msg || error?.message || "";
  return code === -2021 || msg.includes("Order would immediately trigger");
};

const shouldClosePositionOnStopLossFailure = () => true;

const closePositionOnStopLossFailure = async (
  symbol,
  quantity,
  positionSide,
  error,
) => {
  const orderSide = positionSide === "LONG" ? "SELL" : "BUY";
  const order = await client.newOrder(symbol, orderSide, "MARKET", {
    quantity: Math.abs(quantity),
    reduceOnly: true,
  });

  if (order?.data?.orderId) {
    const reason =
      error?.response?.data?.msg || error?.message || "stop loss order failed";
    console.warn(
      `⚠️ ${symbol} SL 주문 실패로 포지션 즉시 청산 완료: reason=${reason}, side=${orderSide}, qty=${Math.abs(quantity)}, orderId=${order.data.orderId}`,
    );
    await clearAllPositionState(symbol);
    return "CLOSED";
  }

  return false;
};

function roundByTickSize(price, tickSize, positionSide) {
  if (!tickSize || !price) return price;

  // 1. 우리가 만든 정밀 유틸리티 사용 (지수 표기법 완벽 대응)
  const precision = getPrecisionFromTick(tickSize);

  // 2. 부동 소수점 나눗셈 오차 보정 (Epsilon 보정)
  // 1e-12 정도의 미세한 값을 더하거나 빼서 floor/ceil이 오작동하는 것을 방지합니다.
  const eps = 0.000000000001;

  let rounded;
  if (positionSide === "LONG") {
    // LONG: 호가 단위로 내림 (더 낮은 가격에 매수 시도)
    rounded = Math.floor(price / tickSize + eps) * tickSize;
  } else {
    // SHORT: 호가 단위로 올림 (더 높은 가격에 매도 시도)
    rounded = Math.ceil(price / tickSize - eps) * tickSize;
  }

  // 3. toFixed로 최종 정밀도 고정 후 숫자로 변환
  return Number(rounded.toFixed(precision));
}

function roundPrice(price, tickSize) {
  if (!tickSize || !price) return price;
  const precision = getPrecisionFromTick(tickSize);
  return Number((Math.floor(price / tickSize) * tickSize).toFixed(precision));
}

export function roundQuantity(quantity, stepSize) {
  if (!stepSize || !quantity) return quantity;

  const precision = getPrecisionFromTick(stepSize);
  const multiplier = Math.floor(quantity / stepSize + 0.000000000001);
  const rounded = multiplier * stepSize;

  return Number(rounded.toFixed(precision));
}
const calculateQuantity = async (
  _symbol,
  _tradeAmount,
  _latestPrice,
  _stepSize,
) => {
  const leverage = getLeverage(_symbol);
  const rawQuantity = (_tradeAmount * leverage) / _latestPrice;
  const quantity = roundQuantity(rawQuantity, _stepSize);

  return quantity;
};

const logQuantityDebug = ({
  symbol,
  tradeAmount,
  leverage,
  latestPrice,
  stepSize,
  quantity,
}) => {
  const { DEBUG_MODE } = getSetup();
  if (!DEBUG_MODE) return;

  const rawQuantity =
    Number.isFinite(Number(latestPrice)) && Number(latestPrice) > 0
      ? (Number(tradeAmount) * Number(leverage)) / Number(latestPrice)
      : NaN;
  console.log(
    `[DEBUG] ${symbol} quantity calc: tradeAmount=${tradeAmount}, leverage=${leverage}, latestPrice=${latestPrice}, stepSize=${stepSize}, rawQty=${rawQuantity}, roundedQty=${quantity}`,
  );
};

const isValidOrderQuantity = (quantity) =>
  Number.isFinite(Number(quantity)) && Number(quantity) > 0;

const getMinimumTradeAmountText = ({ latestPrice, stepSize, leverage }) => {
  const price = Number(latestPrice);
  const minUnit = Number(stepSize);
  const lev = Number(leverage);

  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(minUnit) ||
    minUnit <= 0 ||
    !Number.isFinite(lev) ||
    lev <= 0
  ) {
    return "";
  }

  const minimumTradeAmount = (price * minUnit) / lev;
  return ` 최소 주문 단위=${minUnit}개라서 FIXED_TRADE_USDT가 최소 약 ${minimumTradeAmount.toFixed(4)} USDT 이상 필요합니다.`;
};
export const calculateTradeAmount = () => {
  const { FIXED_TRADE_USDT } = getSetup();
  return FIXED_TRADE_USDT;
};

export function getPriceDeductedBySetUpPercent(
  _symbol,
  _latestPrice,
  _positionSide,
) {
  const { TARGET_ENTRY_PRICE_PERCENT } = getSetup();
  const entryPercent = TARGET_ENTRY_PRICE_PERCENT;
  let entryOffset = (_latestPrice * entryPercent) / 100;
  const tickSize = getTickSize(_symbol);
  const targetEntryPrice = roundPrice(
    _latestPrice + (_positionSide === "LONG" ? -entryOffset : entryOffset),
    tickSize,
  );

  return targetEntryPrice;
}

// ------------------ ASTER INFO ------------------
export async function getLotSize(_symbol) {
  if (lotSizeBySymbol[_symbol]) return lotSizeBySymbol[_symbol];

  try {
    const { data } = await axios.get(
      "https://fapi.asterdex.com/fapi/v1/exchangeInfo",
    );

    const symbolInfo = data.symbols.find((s) => s.symbol === _symbol);
    if (!symbolInfo) {
      throw new Error(`[${_symbol}] 거래소에 해당 심볼 정보가 없습니다.`);
    }

    const lotSizeFilter = symbolInfo.filters.find(
      (f) => f.filterType === "LOT_SIZE",
    );

    if (!lotSizeFilter) {
      throw new Error(`[${_symbol}] LOT_SIZE 필터 정보를 찾을 수 없습니다.`);
    }

    lotSizeBySymbol[_symbol] = parseFloat(lotSizeFilter.stepSize);
    maxQtyBySymbol[_symbol] = parseFloat(lotSizeFilter.maxQty);

    return lotSizeBySymbol[_symbol];
  } catch (error) {
    console.error(`❌ [${_symbol}] LOT_SIZE 조회 실패: ${error.message}`);
    throw error;
  }
}

export async function getMaxQty(_symbol) {
  if (maxQtyBySymbol[_symbol]) return maxQtyBySymbol[_symbol];

  await getLotSize(_symbol);

  if (!maxQtyBySymbol[_symbol]) {
    throw new Error(
      `[${_symbol}] MAX_QTY (최대 주문 수량) 정보를 찾을 수 없습니다.`,
    );
  }

  return maxQtyBySymbol[_symbol];
}

// ------------------ MARGIN & LEVERAGE ------------------
export async function setMarginType(symbol, { force = false } = {}) {
  const { MARGIN_TYPE } = getSetup();
  if (!force && isMarginSetUp[symbol] === MARGIN_TYPE) return;
  try {
    await client.changeMarginType(symbol, MARGIN_TYPE);
    console.log(`\n✅ ${symbol} 레버리지 마진 타입 완료: ${MARGIN_TYPE}`);
    isMarginSetUp[symbol] = MARGIN_TYPE;
    return true;
  } catch (error) {
    const code = error?.response?.data?.code;
    const msg = error?.response?.data?.msg || error?.message || String(error);
    if (code === -4168) {
      console.log(
        `\n⚠️ ${symbol} 마진 타입 변경 실패: Multi-Assets mode에서는 ISOLATED 전환이 불가합니다. 현재 Aster 계정 모드를 확인하세요.`,
      );
    } else {
      console.log(`\n⚠️ ${symbol} 마진 타입 변경 실패: ${msg}`);
    }
    return false;
  }
}
export async function setLeverage(symbol, targetLeverage, { force = false } = {}) {
  if (!force && isLeverageSetUp[symbol] === targetLeverage) return;
  try {
    await client.changeInitialLeverage(symbol, targetLeverage);
    isLeverageSetUp[symbol] = targetLeverage;
    return true;
  } catch (error) {
    const msg = error?.response?.data?.msg || error?.message || String(error);
    console.log(`\n⚠️ ${symbol} 레버리지 변경 실패: ${msg}`);
    return false;
  }
}
// ------------------ OPEN ORDER POSITION ------------------
export const openPosition = async (_symbol, _positionSide, _entryPrice) => {
  return withTradeSafeGuard(_symbol, async () => {
    try {
      if (!canAttemptOrder(_symbol)) {
        return;
      }
      if (hasPosition(_symbol)) {
        console.log(`⚠️ ${_symbol} openPosition 내 포지션 중복 감지`);
        return null;
      }

      if (hasOpenOrder(_symbol)) {
        console.log(`⚠️ ${_symbol} openPosition 내 오픈오더 중복 감지`);
        return null;
      }

      // 최대 포지션 체크
      if (!checkMaximumPosition()) {
        console.log(`⚠️ 최대 포지션 수 초과, ${_symbol} 주문 취소`);
        return null;
      }

      const tradeAmount = calculateTradeAmount();
      const leverage = getLeverage(_symbol);
      if (!checkMinNotionalValue(_symbol, tradeAmount * leverage)) return;

      _entryPrice = parseFloat(_entryPrice);

      const { REVERSE_MODE } = getSetup();
      _positionSide = REVERSE_MODE
        ? _positionSide === "LONG"
          ? "SHORT"
          : "LONG"
        : _positionSide;
      const orderSide = _positionSide === "LONG" ? "BUY" : "SELL";

      const stepSize = await getLotSize(_symbol);
      let quantity = await calculateQuantity(
        _symbol,
        tradeAmount,
        _entryPrice,
        stepSize,
      );
      logQuantityDebug({
        symbol: _symbol,
        tradeAmount,
        leverage,
        latestPrice: _entryPrice,
        stepSize,
        quantity,
      });
      if (!isValidOrderQuantity(quantity)) {
        console.warn(
          `⚠️ ${_symbol} ${_positionSide} 주문 수량이 최소 단위 미만이라 스킵합니다.${getMinimumTradeAmountText({
            latestPrice: _entryPrice,
            stepSize,
            leverage,
          })} 현재 계산값: tradeAmount=${tradeAmount}, leverage=${leverage}, entryPrice=${_entryPrice}, stepSize=${stepSize}, quantity=${quantity}`,
        );
        return null;
      }

      const order = await client.newOrder(_symbol, orderSide, "LIMIT", {
        quantity,
        price: _entryPrice,
        timeInForce: "GTC",
      });
      console.log(
        `✅ ${_symbol} ${_positionSide} 포지션 오픈 예약 완료! 주문 ID - ${order.data.orderId}`,
      );

      // 임시로 저장하기, 중복 주문때문에... updateUserOpenOrders 함수에서 다시 재저장함.
      setOpenOrders(_symbol, {
        price: parseFloat(_entryPrice),
        positionAmt: parseFloat(quantity),
        positionSide: _positionSide,
      });

      return order;
    } catch (error) {
      const msg = error?.response?.data?.msg || error?.message || String(error);

      if (msg.includes("Margin is insufficient")) {
        fetchAndUpdateUserAvailableUSDT();
      }

      console.error(`❌ ${_symbol} ${_positionSide} 포지션 오픈 실패:`, msg);
    }
  });
};

// ------------------ MARKET POSITION ------------------
export const openMarketPosition = async (
  _symbol,
  _positionSide,
  _latestPrice,
) => {
  return withTradeSafeGuard(_symbol, async () => {
    try {
      // 최대 포지션 체크
      if (!checkMaximumPosition()) {
        console.log(`⚠️ 최대 포지션 수 초과, ${_symbol} 주문 취소`);
        return null;
      }
      const tradeAmount = calculateTradeAmount();

      const leverage = getLeverage(_symbol);
      if (!checkMinNotionalValue(_symbol, tradeAmount * leverage)) return;

      const latestPrice = parseFloat(_latestPrice);

      const { REVERSE_MODE } = getSetup();
      _positionSide = REVERSE_MODE
        ? _positionSide === "LONG"
          ? "SHORT"
          : "LONG"
        : _positionSide;
      const orderSide = _positionSide === "LONG" ? "BUY" : "SELL";

      const stepSize = await getLotSize(_symbol);

      let quantity = await calculateQuantity(
        _symbol,
        tradeAmount,
        latestPrice,
        stepSize,
      );
      const maxQty = await getMaxQty(_symbol);
      quantity = Math.min(quantity, maxQty);
      quantity = roundQuantity(quantity, stepSize);
      logQuantityDebug({
        symbol: _symbol,
        tradeAmount,
        leverage,
        latestPrice,
        stepSize,
        quantity,
      });
      if (!isValidOrderQuantity(quantity)) {
        console.warn(
          `⚠️ ${_symbol} ${_positionSide} 주문 수량이 최소 단위 미만이라 스킵합니다.${getMinimumTradeAmountText({
            latestPrice,
            stepSize,
            leverage,
          })} 현재 계산값: tradeAmount=${tradeAmount}, leverage=${leverage}, latestPrice=${latestPrice}, stepSize=${stepSize}, quantity=${quantity}`,
        );
        return null;
      }

      const order = await client.newOrder(_symbol, orderSide, "MARKET", {
        quantity,
      });
      console.log(
        `✅ [${getKstTimeText()} KST] ${_symbol} ${_positionSide} 오픈 완료! 주문 ID: ${order.data.orderId}`,
      );

      setOpenOrders(_symbol, {
        price: latestPrice,
        positionAmt: quantity,
        positionSide: _positionSide,
      });

      return order;
    } catch (error) {
      const msg = error?.response?.data?.msg || error?.message || String(error);

      if (msg.includes("Margin is insufficient")) {
        fetchAndUpdateUserAvailableUSDT();
      }

      console.error(`❌ ${_symbol} ${_positionSide} 포지션 오픈 실패:`, msg);
    }
  });
};
// ------------------ STOP LOSS ------------------
export const openStopLossBySetUpPercent = async (
  symbol,
  quantity,
  openAlgoTpSlOrders,
  positionSide,
  entryPrice,
  initialMargin,
  existingStopLossOrder,
) => {
  return withTradeSafeGuard(symbol, async () => {
    try {
      // 1) 수량 계산 (stepSize 기준)
      const stepSize = await getLotSize(symbol);
      if (!stepSize) {
        console.warn(`⚠️ ${symbol} stepSize 조회 실패, SL 스킵`);
        return false;
      }

      quantity = roundQuantity(Math.abs(quantity), stepSize);
      if (quantity <= 0) {
        console.warn(`-❌ ${symbol} 수량이 최소 단위 이하, SL 스킵`);
        return false;
      }

      // 2) % 기준 SL 가격 계산 (tickSize 기준)
      const tickSize = getTickSize(symbol);
      if (!tickSize) {
        console.warn(`⚠️ ${symbol} tickSize 조회 실패, SL 스킵`);
        return false;
      }
      const { APPLY_LEVERAGE_PNL, STOP_LOSS_PERCENT } = getSetup();
      const leverage = getLeverage(symbol) || 1;
      const targetLoss =
        ((initialMargin * Math.abs(STOP_LOSS_PERCENT)) / 100) *
        (APPLY_LEVERAGE_PNL ? 1 : leverage);
      const lossPerUnit = targetLoss / quantity;

      const rawSlPrice =
        positionSide === "LONG"
          ? entryPrice - lossPerUnit
          : entryPrice + lossPerUnit;

      const slPrice = roundByTickSize(rawSlPrice, tickSize, positionSide);

      if (!isFinite(slPrice) || Number(slPrice) <= 0) {
        console.warn(`⚠️ ${symbol} 계산된 SL 가격 비정상, SL 스킵`);
        return false;
      }

      const existingSlPrice = getAlgoOrderTriggerPrice(existingStopLossOrder);
      if (
        existingSlPrice != null &&
        Math.abs(existingSlPrice - slPrice) < tickSize / 2
      ) {
        console.log(`✅ ${symbol} 기존 SL 유지: ${existingSlPrice}`);
        return true;
      }

      // 3) 주문 방향 결정
      const orderSide = positionSide === "LONG" ? "SELL" : "BUY";

      if (existingStopLossOrder) {
        // 기존 SL 가격이 달라질 때만 취소 후 재생성한다.
        await cancelAlgoStopLoss(symbol, positionSide, openAlgoTpSlOrders);
      }

      // 4) SL 주문 생성
      const order = await algoOrder({
        symbol,
        side: orderSide,
        type: "STOP_MARKET",
        triggerPrice: slPrice,
        closePosition: true,
      });

      if (order) {
        const orderId =
          order?.algoId ||
          order?.orderId ||
          order?.data?.algoId ||
          order?.data?.orderId;
        console.log(
          `✅ ${symbol} 퍼센트 기반 SL 주문 완료! 주문 ID: ${orderId || "unknown"}`,
        );
        return true;
      }

      return false;
    } catch (error) {
      if (shouldClosePositionOnStopLossFailure(error)) {
        try {
          return await closePositionOnStopLossFailure(
            symbol,
            quantity,
            positionSide,
            error,
          );
        } catch (closeError) {
          console.error(
            `❌ ${symbol} SL 주문 실패 후 포지션 청산 실패:`,
            closeError?.response?.data || closeError?.message || closeError,
          );
        }
      }

      console.error(
        `❌ ${symbol} 퍼센트기반 SL 주문 실패:`,
        error?.response?.data || error?.message || error,
      );
      return false;
    }
  });
};

// ------------------ CLOSE POSITION ------------------
export const clearAllPositionState = async (symbol) => {
  const { USE_ALGO_STOP_LOSS = false } = getSetup();
  if (USE_ALGO_STOP_LOSS) {
    try {
      // 수익시 SL 주문 취소 (안정용)
      const openAlgoTpSlOrders = await getOpenAlgoTpSlOrders({ symbol });
      await cancelAlgoStopLoss(symbol, null, openAlgoTpSlOrders);
    } catch (error) {
      console.error(
        `❌ ${symbol} 포지션 초기화 중 SL 취소 실패:`,
        error?.response?.data || error?.message || error,
      );
    }
  }

  // 포지션 청산 후 메모리 포지션 선제적으로 삭제 (안정용)
  // - 유저웹소켓에서도 삭제하나, 타이밍 자체가 어긋나 꼬일 수 있어서 선제적으로 포지션 지우기
  clearPosition(symbol);
  // 분할판매 초기화  (안정용)
  // - 유저웹소켓에서도 삭제하나, 타이밍 자체가 어긋나 꼬일 수 있어서 선제적으로 포지션 지우기
  await clearTradeHistoryBySymbol(symbol);
};

export const closePosition = async (_symbol, _positionAmt, _positionSide) => {
  return withTradeSafeGuard(_symbol, async () => {
    try {
      const { PARTIAL_SELL_ON, PARTIAL_SELL_COUNTER, PARTIAL_SELL_COOL_TIME } =
        getSetup();
      const { partialSell, partialSellTime } =
        await getPartialTradeHistory(_symbol);

      // 분할판매 쿨타임 여건 체크 (쿨타임 내에는 분할 판매 안함)
      if (partialSellTime + PARTIAL_SELL_COOL_TIME * 1000 > Date.now()) {
        console.log(
          `⚠️ ${_symbol} 분할 판매 ${PARTIAL_SELL_COOL_TIME}초 쿨타임 중입니다.`,
        );
        return;
      }

      if (!_positionAmt || Math.abs(_positionAmt) <= 0) {
        console.log(`⚠️ ${_symbol}에 포지션이 없습니다.`);
        return;
      }

      // PARTIAL_SELL_ON에 따라 분할 판매 여부 결정 후 _positionAmt 산출
      const originalPositionAmt = _positionAmt;
      _positionAmt = computePositionAmount(_symbol, _positionAmt);

      const orderSide = _positionSide === "LONG" ? "SELL" : "BUY";
      const stepSize = await getLotSize(_symbol);

      let quantity = roundQuantity(Math.abs(_positionAmt), stepSize);
      let isFullClose = false;

      if (quantity <= 0) {
        isFullClose = true;
        quantity = roundQuantity(Math.abs(originalPositionAmt), stepSize);
        console.log(
          `⚠️ ${_symbol} 분할 수량 최소 단위 이하 → 전체 청산으로 대체`,
        );
      }

      const order = await client.newOrder(_symbol, orderSide, "MARKET", {
        quantity,
        reduceOnly: true,
      });

      if (order && order.data && order.data.orderId) {
        if (PARTIAL_SELL_ON) {
          const isPartialSellUpdated = await updatePartialSellInfo(
            _symbol,
            _positionAmt,
          ); // 분할 판매 정보 업데이트
          if (isPartialSellUpdated) {
            console.log(
              `✅ ${_symbol} 포지션 분할 청산 완료! counter={${(await getPartialTradeHistory(_symbol)).partialSell}/${PARTIAL_SELL_COUNTER}} side=${orderSide}, qty=${quantity}, orderId=${order.data.orderId}`,
            );
          } else {
            console.log(
              `✅ ${_symbol} 최대 분할 판매 횟수 도달, 포지션 완전 청산 완료! side=${orderSide}, qty=${quantity}, orderId=${order.data.orderId}`,
            );
            await clearAllPositionState(_symbol);
          }
        } else {
          console.log(
            `✅ [${getKstTimeText()} KST] ${_symbol} 포지션 청산 완료! side=${orderSide}, qty=${quantity}, orderId=${order.data.orderId}`,
          );
          await clearAllPositionState(_symbol);
        }
        return order;
      }
    } catch (error) {
      // ✅ 중복 청산 에러는 경고로만 처리
      if (
        error?.response?.data?.msg?.includes("ReduceOnly Order is rejected")
      ) {
        console.warn(`⚠️ ${_symbol} 이미 청산된 포지션입니다.`);

        return;
      }

      console.error(
        `❌ ${_symbol} 포지션 청산 실패:`,
        error?.response?.data?.msg || error.message,
      );
    }
  });
};

export const closePartialPositionByDepth = async (
  _symbol,
  _positionAmt,
  _positionSide,
) => {
  return withTradeSafeGuard(_symbol, async () => {
    try {
      if (!_positionAmt || Math.abs(_positionAmt) <= 0) {
        console.log(`⚠️ ${_symbol} depth 부분 청산 수량이 없습니다.`);
        return null;
      }

      const orderSide = _positionSide === "LONG" ? "SELL" : "BUY";
      const stepSize = await getLotSize(_symbol);
      const quantity = roundQuantity(Math.abs(_positionAmt), stepSize);

      if (quantity <= 0) {
        console.log(`⚠️ ${_symbol} depth 부분 청산 수량이 최소 단위 이하입니다.`);
        return null;
      }

      const order = await client.newOrder(_symbol, orderSide, "MARKET", {
        quantity,
        reduceOnly: true,
      });

      if (order?.data?.orderId) {
        console.log(
          `✅ [${getKstTimeText()} KST] ${_symbol} depth 부분 청산 완료! side=${orderSide}, qty=${quantity}, orderId=${order.data.orderId}`,
        );
        return order;
      }

      return null;
    } catch (error) {
      if (
        error?.response?.data?.msg?.includes("ReduceOnly Order is rejected")
      ) {
        console.warn(`⚠️ ${_symbol} 이미 청산된 포지션입니다.`);
        return null;
      }

      console.error(
        `❌ ${_symbol} depth 부분 청산 실패:`,
        error?.response?.data?.msg || error.message,
      );
      return null;
    }
  });
};

// ------------------ CANCEL ORDER ------------------
export const cancelOpenOrder = async (_symbol, _orderId) => {
  return withTradeSafeGuard(_symbol, async () => {
    try {
      const order = await client.cancelOrder(_symbol, { orderId: _orderId });
      if (order) {
        console.log(
          `✅ ${_symbol} 예약 주문 취소 완료! 주문 ID: ${order.data.orderId}`,
        );
        // 안전용으로 선제적 openOrder 삭제
        clearOpenOrder(_symbol);
      }
    } catch (error) {
      console.error(`❌ ${_symbol} 예약 주문 취소 실패:`, error.message);
    }
  });
};

export const cancelAllOpenOrdersBySymbols = async (_symbols) => {
  for (const _symbol of _symbols) {
    try {
      await client.cancelAllOpenOrders(_symbol);
      console.log(`✅ ${_symbol} 예약 주문 취소 완료!`);
      // 안전용으로 선제적 openOrder 삭제
      clearOpenOrder(_symbol);
    } catch (error) {
      console.error(`❌ ${_symbol} 모든 예약 주문 취소 실패:`, error.message);
    }
  }
};
