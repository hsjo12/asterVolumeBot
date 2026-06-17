import pLimit from "p-limit";
import { getSetup } from "../main/setupManager.js";

import {
  getLeverage,
  getMinNotionalValue,
  getSymbolMutex,
} from "../storage/symbols.js";

import {
  addTradeSafeGuard,
  deleteTradeSafeGuard,
  isTradeSafeGuardOn,
} from "../storage/trade.js";

import { getPartialTradeHistory } from "../storage/tradeHistory.js";
import { cancelOpenOrder } from "./positionUtils.js";
import {
  getOpenOrderSortedTimeList,
  getOpenOrders,
  getTotalOpenOrder,
  getTotalPositions,
} from "../storage/userState.js";

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const getKstTimeText = () => {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());
};

export const formatKstTime = (timestamp) => {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(timestamp));
};

export const colorPnlLog = (message, pnl) => {
  const color = pnl >= 0 ? "\x1b[32m" : "\x1b[31m";
  const reset = "\x1b[0m";
  const prefix = pnl >= 0 ? "❤️ " : "💥 ";
  return `${color}${prefix}${message}${reset}`;
};

export const reconnectWithDelay = (wsFn) => {
  setTimeout(async () => {
    try {
      await wsFn();
      console.log("🔁 WebSocket 재연결 성공!");
    } catch (err) {
      console.error("❌ 재연결 실패, 다시 시도 예정:", err.message);
      reconnectWithDelay(wsFn);
    }
  }, 5000);
};

let minNotionalValueFlagBySymbol = new Map();
export const checkMinNotionalValue = (symbol, positionAmt) => {
  const minNotionalValue = getMinNotionalValue(symbol) ?? 7; // default 7 USDT
  if (minNotionalValue > positionAmt) {
    if (!minNotionalValueFlagBySymbol.get(symbol)) {
      console.log(
        `💥 ${symbol}은 최소 주문 금액이 ${minNotionalValue} USDT인데, 현재 ${positionAmt} USDT만 주문하려고 해서 스킵합니다.`,
      );
      minNotionalValueFlagBySymbol.set(symbol, true);
    }

    return false;
  }
  return true;
};

export const checkMaximumPosition = () => {
  const totalPos = getTotalPositions();
  const totalOpen = getTotalOpenOrder();

  const { MAXIMUM_POSITION } = getSetup();
  {
    return totalPos + totalOpen < MAXIMUM_POSITION;
  }

  // 신규 진입은 전체 합이 MAXIMUM_POSITION 미만일 때만 허용
};

export const calculatePnlAndPercentage = (
  symbol,
  positionAmt,
  entryPrice,
  latestPrice,
  positionSide,
  initialMargin,
) => {
  const { APPLY_LEVERAGE_PNL } = getSetup();
  const absAmt = Math.abs(positionAmt);
  let pnl = 0;

  if (positionSide === "LONG") {
    pnl = (latestPrice - entryPrice) * absAmt;
  } else if (positionSide === "SHORT") {
    pnl = (entryPrice - latestPrice) * absAmt;
  } else {
    throw new Error("Position side must be 'LONG' or 'SHORT'");
  }

  let pnlPercent = initialMargin !== 0 ? (pnl / initialMargin) * 100 : 0;

  if (!APPLY_LEVERAGE_PNL) {
    const leverage = getLeverage(symbol);
    if (leverage) {
      pnl = pnl / leverage;
      pnlPercent = pnlPercent / leverage;
    }
  }

  return {
    pnl,
    pnlPercent,
  };
};
export async function safeRequest(fn, ...args) {
  let attempt = 0;
  const MAX_ATTEMPT = 5;

  while (attempt < MAX_ATTEMPT) {
    try {
      const res = await fn(...args);
      await delay(500); // 최소 요청 간격
      return res;
    } catch (err) {
      const status = err.response?.status;
      const msg = err.response?.data?.msg || err.message;
      const code = err.code;

      // -----------------------------
      // 재시도 조건
      // -----------------------------
      if (
        status === 429 || // rate limit
        status === 418 || // banned
        code === "ECONNABORTED" || // timeout
        code === "ENOTFOUND" || // DNS 문제
        code === "EAI_AGAIN" || // DNS 임시 실패
        code === "ECONNRESET" ||
        code === "ETIMEDOUT"
      ) {
        // retry-after 헤더가 있으면 우선 사용
        const retryAfter = Number(err.response?.headers?.["retry-after"]);
        const waitTime = retryAfter
          ? retryAfter * 1000
          : 500 * Math.pow(2, attempt) + Math.random() * 500; // 지수 백오프 + 랜덤 jitter

        const method = err.config?.method?.toUpperCase() || "UNKNOWN";
        const url = err.config?.url || "UNKNOWN";

        console.warn(
          `⏳ 안전 재시도 (${attempt + 1}/${MAX_ATTEMPT}) | ${status || code} ${method} ${url} | ${Math.round(waitTime)}ms 후 재시도 : ${msg}`,
        );

        await delay(waitTime);
        attempt++;
        continue;
      }

      // 재시도 대상이 아니면 에러 throw
      throw err;
    }
  }

  throw new Error("Max retries exceeded for request");
}

export const withTradeSafeGuard = async (symbol, fn) => {
  // ✅ 1차 체크: 이미 SafeGuard가 걸려있으면 즉시 반환
  if (isTradeSafeGuardOn(symbol)) {
    console.log(`⚠️ ${symbol} 이미 거래 처리 중, 스킵`);
    return null;
  }

  try {
    // ✅ 2차 체크: SafeGuard 설정 직전에 재확인 (race condition 방지)
    if (isTradeSafeGuardOn(symbol)) {
      console.log(`⚠️ ${symbol} SafeGuard 경쟁 상태 감지, 스킵`);
      return null;
    }

    // ✅ SafeGuard 활성화
    addTradeSafeGuard(symbol);

    // ✅ 실제 주문 실행
    const result = await fn();
    return result;
  } catch (error) {
    console.error(`❌ ${symbol} SafeGuard 내 에러:`, error.message);
    throw error;
  } finally {
    // ✅ 무조건 SafeGuard 해제 (에러 발생해도)
    deleteTradeSafeGuard(symbol);
  }
};

// utils/asterSafeCall.js
export const asterSafeCall = async (fn, retryDelay = 90000) => {
  try {
    return await fn();
  } catch (error) {
    if (error.response?.data?.code === -1021) {
      console.error("⏳ Timestamp error (-1021). Retrying in 90s...");
      await new Promise((res) => setTimeout(res, retryDelay));
      return asterSafeCall(fn, retryDelay); // 재귀 재시도
    } else {
      throw error;
    }
  }
};

export function getPrecisionFromTick(tickSize) {
  if (!tickSize) return 0;

  // 15자리 정밀도로 변환하여 부동소수점 오차 보정
  let str = Number(tickSize).toPrecision(15).toLowerCase();

  // 1. 지수 표기 처리
  if (str.includes("e")) {
    let [base, expStr] = str.split("e");
    let exp = Number(expStr);

    // base에서 소수점 제거하며 지수 보정
    if (base.includes(".")) {
      const [int, dec] = base.split(".");
      exp -= dec.length;
      base = int + dec;
    }

    // base의 trailing zero 제거하며 지수 보정
    const trimmed = base.replace(/0+$/, "");
    exp += base.length - trimmed.length;

    return Math.max(0, -exp);
  }

  // 2. 일반 소수 처리 (e가 없는 경우)
  // 여기서는 trailing zero를 제거해야 정확한 자릿수가 나옴
  str = str.replace(/0+$/, "").replace(/\.$/, "");
  const parts = str.split(".");
  return parts.length > 1 ? parts[1].length : 0;
}

export const getHourDifference = (currentTime, previousTime) => {
  const diff = currentTime - previousTime;
  const hours = Math.ceil((diff / (1000 * 60 * 60)) * 1000) / 1000;
  return Number(hours.toFixed(1));
};

const lastOrderAttempt = new Map(); // symbol -> timestamp
const ORDER_DEBOUNCE_MS = 2000; // 2초

export function canAttemptOrder(symbol) {
  const lastAttempt = lastOrderAttempt.get(symbol);
  const now = Date.now();

  if (lastAttempt && now - lastAttempt < ORDER_DEBOUNCE_MS) {
    const remaining = ORDER_DEBOUNCE_MS - (now - lastAttempt);
    console.log(`⏱️ ${symbol} 주문 디바운스 활성 (${remaining}ms 남음)`);
    return false;
  }

  lastOrderAttempt.set(symbol, now);

  // ✅ 30초 지난 기록은 메모리 정리
  if (lastOrderAttempt.size > 500) {
    const threshold = now - 30000;
    for (const [sym, time] of lastOrderAttempt.entries()) {
      if (time < threshold) {
        lastOrderAttempt.delete(sym);
      }
    }
  }

  return true;
}
export function renderProgress({ name, current, total, symbol }) {
  const percent = ((current / total) * 100).toFixed(1);
  const message = `⏳ ${name} 로딩중: ${percent}% (${current}/${total}) - ${symbol}`;

  if (
    process.stdout.isTTY &&
    process.stdout.clearLine &&
    process.stdout.cursorTo
  ) {
    process.stdout.clearLine(0);
    process.stdout.cursorTo(0);
    process.stdout.write(message);
  } else {
    console.log(message); // TTY 없으면 그냥 출력
  }
}

export async function processWsBatches(symbols, actionFn, actionName = "작업") {
  if (!symbols || symbols.length === 0) return;

  const BATCH_SIZE = 1;
  const DELAY_BETWEEN_BATCHES = 1000;

  const limit = pLimit(BATCH_SIZE);

  const promises = symbols.map((symbol) =>
    limit(async () => {
      try {
        await actionFn(symbol); // 전달받은 작업(구독 or 해제) 실행
        await delay(DELAY_BETWEEN_BATCHES); // 안전 대기
      } catch (err) {
        console.error(`❌ ${symbol} 웹소켓 ${actionName} 에러:`, err.message);
      }
    }),
  );

  await Promise.all(promises);
}

export const debugLog = (msg, data = null) => {
  const { DEBUG_MODE } = getSetup();
  if (!DEBUG_MODE) return;
  console.log("");
  if (data) {
    console.log(`🐛 ${msg}`, data);
  } else {
    console.log(`🐛 ${msg}`);
  }
};

export const computePositionAmount = (symbol, positionAmt) => {
  const { PARTIAL_SELL_ON, PARTIAL_SELL_COUNTER } = getSetup();
  if (PARTIAL_SELL_ON) {
    const { partialSell, initialPartialSellAmt } =
      getPartialTradeHistory(symbol);

    // 초기 분할 판매 시, 최초 포지션 금액 설정
    if (partialSell === 0) {
      const newInitialPartialSellAmt =
        Math.abs(positionAmt) / PARTIAL_SELL_COUNTER;

      return newInitialPartialSellAmt;
    }

    // 마지막 분할 판매시, 들고 있는 모든 포지션 정리
    else if (
      partialSell + 1 === PARTIAL_SELL_COUNTER ||
      partialSell + 1 >= PARTIAL_SELL_COUNTER
    ) {
      return positionAmt;
    }

    // 그외에의 경우, 분할 판매 증가 및 초기 분할 판매 금액 반환
    else {
      return initialPartialSellAmt;
    }
  }

  return positionAmt;
};

export const checkOpenOrder = async () => {
  const timeList = getOpenOrderSortedTimeList();
  const currentTime = Date.now();

  const { CANCEL_ORDER_TIME = 1 } = getSetup();
  const cancelOrderMinutes = Number(CANCEL_ORDER_TIME);
  if (!Number.isFinite(cancelOrderMinutes) || cancelOrderMinutes <= 0) return;

  for (const { symbol, time, orderId } of timeList) {
    if (time + cancelOrderMinutes * 60_000 < currentTime) {
      const mutex = getSymbolMutex(symbol);

      await mutex.runExclusive(async () => {
        const openOrder = getOpenOrders(symbol);

        if (!openOrder || openOrder.orderId !== orderId) {
          return;
        }
        await cancelOpenOrder(symbol, orderId);
      });
    } else {
      break;
    }
  }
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
