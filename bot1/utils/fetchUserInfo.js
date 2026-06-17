import {
  clearAllTheOpenOrders,
  setFutureUSDTBalance,
  setOpenOrders,
  captureSortedOpenOrderTime,
  overwritePosition,
  hasPosition,
  getPositionSymbols,
} from "../storage/userState.js";

import { client } from "./client.js";

import {
  clearTradeHistoryBySymbol,
  initTradeHistory,
} from "../storage/tradeHistory.js";
import { asterSafeCall, colorPnlLog, formatKstTime } from "./utils.js";
import { getTargetSymbols } from "../storage/symbols.js";

import { cancelAlgoStopLoss, getOpenAlgoTpSlOrders } from "./client/algoOrders.js";
import { getSetup } from "../main/setupManager.js";
import { syncPositionMarketDataSubscriptions } from "../websocket/positionMarketDataWebsocket.js";

const updateUserAvailableUSDT = async (_balanceData = null) => {
  try {
    // Futures 계좌 잔액 조회
    let balanceData;
    if (_balanceData == null) {
      balanceData = await getSafeAccountInformation();
    } else {
      balanceData = _balanceData;
    }

    const usdtBalance = balanceData.assets.find((b) => b.asset === "USDT");
    const availableUSDTBalance =
      usdtBalance && parseFloat(usdtBalance.availableBalance) > 1
        ? parseFloat(usdtBalance.availableBalance)
        : 0;
    setFutureUSDTBalance(availableUSDTBalance || 0);
  } catch (error) {
    console.error("\n-❌ 잔액 조회 실패:", error);
  }
};

const STOP_LOSS_RETRY_DELAYS_MS = [3000, 10000, 30000, 60000];
const stopLossRetryTimers = new Map();
const stopLossRetryAttempts = new Map();

const clearStopLossRetry = (symbol) => {
  const timer = stopLossRetryTimers.get(symbol);
  if (timer) clearTimeout(timer);
  stopLossRetryTimers.delete(symbol);
  stopLossRetryAttempts.delete(symbol);
};

const scheduleStopLossRetry = (symbol) => {
  const { USE_ALGO_STOP_LOSS = false } = getSetup();
  if (!USE_ALGO_STOP_LOSS || stopLossRetryTimers.has(symbol)) return;

  const attempt = stopLossRetryAttempts.get(symbol) || 0;
  if (attempt >= STOP_LOSS_RETRY_DELAYS_MS.length) {
    console.error(`❌ ${symbol} SL 생성 재시도 한도 초과`);
    return;
  }

  const delayMs = STOP_LOSS_RETRY_DELAYS_MS[attempt];
  stopLossRetryAttempts.set(symbol, attempt + 1);
  console.warn(
    `⚠️ ${symbol} SL 없음/생성 실패, ${Math.round(delayMs / 1000)}초 후 재시도 (${attempt + 1}/${STOP_LOSS_RETRY_DELAYS_MS.length})`,
  );

  const timer = setTimeout(async () => {
    stopLossRetryTimers.delete(symbol);
    try {
      await renewOpenSL(symbol);
    } catch (error) {
      console.error(
        `❌ ${symbol} SL 재시도 실행 실패:`,
        error?.response?.data || error?.message || error,
      );
      scheduleStopLossRetry(symbol);
    }
  }, delayMs);

  stopLossRetryTimers.set(symbol, timer);
};

const updateUserPosition = async (
  _positionData = null,
  _openAlgoTpSlOrders = null,
  eventTriggerSymbol = null,
  { renewAllStopLoss = false } = {},
) => {
  try {
    let positionData;
    let openAlgoTpSlOrders;

    // 포지션 데이터 가져오기
    if (_positionData == null) {
      positionData = await getSafeAccountInformation();
    } else {
      positionData = _positionData;
    }

    // open algo(TP/SL) order 데이터 가져오기
    if (_openAlgoTpSlOrders == null) {
      openAlgoTpSlOrders = await getOpenAlgoTpSlOrders();
    } else {
      openAlgoTpSlOrders = _openAlgoTpSlOrders;
    }

    // 추가 포지션 정보 가져오기
    const positionInformation = await getSafePositionInformation();

    const newPositionsMap = new Map();

    // 필터링된 포지션 반복 처리
    const filteredPositions = positionData.positions.filter(
      (p) =>
        parseFloat(p.positionAmt) !== 0 &&
        getTargetSymbols().includes(p.symbol),
    );

    const previousSymbols = getPositionSymbols();

    // 🔴 현재 포지션 심볼 목록
    const currentSymbols = filteredPositions.map((p) => p.symbol);
    // Memory dcaData -> 파일 저장
    for (const p of filteredPositions) {
      const {
        symbol,
        positionAmt,
        unrealizedProfit,
        initialMargin,
        notional,
        updateTime,
      } = p;

      const matchedInfo = positionInformation.find((v) => v.symbol === symbol);
      if (!matchedInfo) continue;

      const {
        entryPrice,
        liquidationPrice,
        updateTime: positionInfoUpdateTime,
      } = matchedInfo;
      const filledTime = +(updateTime || positionInfoUpdateTime || 0);

      const positionSide = +positionAmt > 0 ? "LONG" : "SHORT";
      const isNewPosition = !previousSymbols.includes(symbol);
      const isEventTriggerSymbol = eventTriggerSymbol === symbol;
      const profitPercent = initialMargin
        ? (unrealizedProfit / initialMargin) * 100
        : 0;
      const latestPrice = positionAmt ? Math.abs(notional / positionAmt) : 0;
      const formattedPnl = (+unrealizedProfit).toFixed(2);
      const formattedPnlPercent = profitPercent.toFixed(2);

      const { ENTRY_TAKE_PROFIT_PERCENT = false } = getSetup();
      if (
        ENTRY_TAKE_PROFIT_PERCENT !== false &&
        isEventTriggerSymbol &&
        isNewPosition &&
        profitPercent >= ENTRY_TAKE_PROFIT_PERCENT
      ) {
        const { closePosition } = await import("./positionUtils.js");
        const closeResult = await closePosition(
          symbol,
          +positionAmt,
          positionSide,
        );

        if (closeResult) {
          const now = Date.now();
          console.log(
            colorPnlLog(
              `[${formatKstTime(now)} KST] ${symbol} ${positionSide} 진입(ENTRY) 청산: 진입가 ${entryPrice}, 청산가 ${latestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
              +unrealizedProfit,
            ),
          );
          clearStopLossRetry(symbol);
          continue;
        }
      }

      newPositionsMap.set(symbol, {
        positionAmt: +positionAmt,
        unrealizedProfit: +unrealizedProfit,
        initialMargin: +initialMargin,
        notional: +notional,
        positionSide,
        profitPercent,
        entryPrice: +entryPrice,
        liquidationPrice: +liquidationPrice,
        filledTime,
      });

      const existingStopLossOrder = getStopLossOrder(
        symbol,
        positionSide,
        openAlgoTpSlOrders,
      );
      const { USE_ALGO_STOP_LOSS = false } = getSetup();
      const shouldSyncStopLoss =
        renewAllStopLoss ||
        isEventTriggerSymbol ||
        (USE_ALGO_STOP_LOSS && !existingStopLossOrder);

      // 새포지션 메모리 분할판매 정보 초기화
      if (shouldSyncStopLoss) {
        if (isNewPosition) {
          await initTradeHistory(symbol);
        }

        if (USE_ALGO_STOP_LOSS) {
          const { openStopLossBySetUpPercent } =
            await import("./positionUtils.js");
          const stopLossReady = await openStopLossBySetUpPercent(
            symbol,
            positionAmt,
            openAlgoTpSlOrders,
            positionSide,
            +entryPrice,
            +initialMargin,
            existingStopLossOrder,
          );

          if (stopLossReady === "CLOSED") {
            newPositionsMap.delete(symbol);
            clearStopLossRetry(symbol);
            continue;
          }

          if (stopLossReady) {
            clearStopLossRetry(symbol);
          } else {
            scheduleStopLossRetry(symbol);
          }
        } else if (existingStopLossOrder) {
          clearStopLossRetry(symbol);
          await cancelAlgoStopLoss(symbol, positionSide, openAlgoTpSlOrders);
        } else {
          clearStopLossRetry(symbol);
        }
      }
    }

    // 포지션은 없는데 SL만 남아 있는 경우 → SL 취소
    const uselessSLOrders = openAlgoTpSlOrders.filter(
      (order) =>
        [
          "STOP",
          "STOP_MARKET",
          "TAKE_PROFIT",
          "TAKE_PROFIT_MARKET",
          "TRAILING_STOP_MARKET",
        ].includes(order.orderType ?? order.type) &&
        (order.closePosition === true || order.closePosition === "true") &&
        !currentSymbols.includes(order.symbol),
    );

    for (const order of uselessSLOrders) {
      console.log(`🧹 포지션 없음 → SL 취소: ${order.symbol}`);
      await cancelAlgoStopLoss(
        order.symbol,
        order.side === "SELL" ? "LONG" : "SHORT",
        openAlgoTpSlOrders,
      );
    }

    // 파일과 메모리 모두에서 청산된 심볼 제거
    const closedSymbols = previousSymbols.filter(
      (symbol) => !currentSymbols.includes(symbol),
    );
    for (const symbol of closedSymbols) {
      clearStopLossRetry(symbol);
      await clearTradeHistoryBySymbol(symbol);
    }

    // 포지션 최신화
    overwritePosition(newPositionsMap);
    syncPositionMarketDataSubscriptions([...newPositionsMap.keys()]);
  } catch (error) {
    console.error("\n-❌ 포지션 조회 실패:", error);
  }
};

const getStopLossOrder = (_symbol, _positionSide, _openOrdersData) => {
  return _openOrdersData.find(
    (o) =>
      o.symbol === _symbol &&
      ((o.orderType ?? o.type) === "STOP" ||
        (o.orderType ?? o.type) === "STOP_MARKET") &&
      (o.closePosition === true || o.closePosition === "true") &&
      ((o.side === "SELL" && _positionSide === "LONG") ||
        (o.side === "BUY" && _positionSide === "SHORT")),
  );
};

const updateUserOpenOrders = async (_openOrdersData) => {
  let openOrdersData;

  // open order 데이터 가져오기
  if (_openOrdersData == null) {
    openOrdersData = await getSafeOpenOrders();
  } else {
    openOrdersData = _openOrdersData;
  }
  // 초기화
  clearAllTheOpenOrders();

  for (const order of openOrdersData) {
    const { type, symbol, price, origQty, side, orderId, time } = order;
    // type : STOP, TAKE_PROFIT
    // LIMIT 주문만 저장해서, 일정시간 지난 후 예약주문 취소 및 checkMaximumPosition 에서 사용.
    if (type === "LIMIT") {
      //side: 'SELL' or 'BUY'
      const positionSide = side === "BUY" ? "LONG" : "SHORT";
      setOpenOrders(symbol, {
        price: parseFloat(price),
        positionAmt: parseFloat(origQty),
        positionSide,
        orderId,
        time,
      });
    }
  }

  // capture open orders time
  captureSortedOpenOrderTime();
};

const FETCH_ALL_DEBOUNCE_MS = 800;
const debouncedFetchTimers = new Map();
const debouncedFetchInFlight = new Set();
const debouncedFetchPending = new Set();

const getDebouncedFetchKey = (eventTriggerSymbol) =>
  eventTriggerSymbol || "__ALL__";

const runDebouncedFetchAllTheUserInfo = async (
  key,
  eventTriggerSymbol,
  delayMs,
) => {
  if (debouncedFetchInFlight.has(key)) {
    debouncedFetchPending.add(key);
    return;
  }

  debouncedFetchInFlight.add(key);
  try {
    await fetchAllTheUserInfo(eventTriggerSymbol);
  } catch (error) {
    console.error(
      `❌ ${eventTriggerSymbol || "ALL"} debounced user info fetch 실패:`,
      error?.response?.data || error?.message || error,
    );
  } finally {
    debouncedFetchInFlight.delete(key);

    if (debouncedFetchPending.delete(key)) {
      scheduleFetchAllTheUserInfo(eventTriggerSymbol, delayMs);
    }
  }
};

export function scheduleFetchAllTheUserInfo(
  eventTriggerSymbol = null,
  delayMs = FETCH_ALL_DEBOUNCE_MS,
) {
  const key = getDebouncedFetchKey(eventTriggerSymbol);
  const existingTimer = debouncedFetchTimers.get(key);
  if (existingTimer) clearTimeout(existingTimer);

  const timer = setTimeout(() => {
    debouncedFetchTimers.delete(key);
    runDebouncedFetchAllTheUserInfo(key, eventTriggerSymbol, delayMs);
  }, delayMs);

  debouncedFetchTimers.set(key, timer);
}

export async function fetchUserAvailableUSDTAndOpenOrders() {
  // ✅ 계정 정보 (잔고 + 포지션)
  const data = await getSafeAccountInformation();
  const openOrdersData = await getSafeOpenOrders();

  // ✅ 현재 사용 가능 USDT 저장
  await updateUserAvailableUSDT(data);

  // ✅ 포지션 저장
  await updateUserOpenOrders(openOrdersData);
}

export async function fetchAllTheUserInfo(
  eventTriggerSymbol = null,
  { renewAllStopLoss = false } = {},
) {
  // ✅ 계정 정보 (잔고 + 포지션)
  const data = await getSafeAccountInformation();
  const openOrdersData = await getSafeOpenOrders();
  const openAlgoTpSlOrders = await getOpenAlgoTpSlOrders();

  // ✅ 현재 사용 가능 USDT 저장
  await updateUserAvailableUSDT(data);

  // ✅ 포지션 저장
  await updateUserPosition(data, openAlgoTpSlOrders, eventTriggerSymbol, {
    renewAllStopLoss,
  });

  // ✅ 미체결 주문
  await updateUserOpenOrders(openOrdersData);
}

export async function fetchAndUpdateUserAvailableUSDT() {
  const data = await getSafeAccountInformation();
  // ✅ 현재 사용 가능 USDT 저장
  await updateUserAvailableUSDT(data);
}

export async function renewOpenSL(eventTriggerSymbol = null) {
  // ✅ 계정 정보 (잔고 + 포지션)
  const data = await getSafeAccountInformation();
  const openOrdersData = await getSafeOpenOrders();
  const openAlgoTpSlOrders = await getOpenAlgoTpSlOrders();
  await updateUserPosition(data, openAlgoTpSlOrders, eventTriggerSymbol, {
    renewAllStopLoss: eventTriggerSymbol == null,
  });
  // ✅ 미체결 주문
  await updateUserOpenOrders(openOrdersData);
}

export const getSafeAccountInformation = async (ignoreExcludedList = false) => {
  const { EXCLUDED_COIN_LIST } = getSetup();
  const res = await asterSafeCall(() => client.getAccountInformationV3());
  return {
    ...res.data,
    positions: ignoreExcludedList
      ? res.data.positions
      : res.data.positions.filter(
          (p) => !EXCLUDED_COIN_LIST.includes(p.symbol),
        ),
  };
};

// 안전한 open orders 호출
export const getSafeOpenOrders = async (ignoreExcludedList = false) => {
  const { EXCLUDED_COIN_LIST } = getSetup();
  const res = await asterSafeCall(() => client.getCurrentAllOpenOrders());
  return ignoreExcludedList
    ? res.data
    : res.data.filter((o) => !EXCLUDED_COIN_LIST.includes(o.symbol));
};

// 안전한 position information 호출
export const getSafePositionInformation = async (
  ignoreExcludedList = false,
) => {
  const { EXCLUDED_COIN_LIST } = getSetup();
  const res = await asterSafeCall(() => client.getPositionInformationV3());

  return ignoreExcludedList
    ? res.data
    : res.data.filter((p) => !EXCLUDED_COIN_LIST.includes(p.symbol));
};
