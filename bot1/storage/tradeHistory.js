import { getSetup } from "../main/setupManager.js";
import {
  deleteTradeHistoryBySymbol,
  readTradeHistory,
  writeTradeHistoryBySymbol,
} from "../utils/fileUtils.js";
import { getPrecisionFromTick } from "../utils/utils.js";
import { getTickSize } from "./symbols.js";
let tradeHistory = {}; // {"ETHUSDT": {"dca": 1, "pyramiding": 1, "partialSell": 2, "initialPartialSellAmt": 0, "partialSellTime":0}, ...}

export const initTradeHistory = (symbol) => {
  if (tradeHistory[symbol] == null) {
    tradeHistory[symbol] = {
      partialSell: 0,
      initialPartialSellAmt: 0,
      partialSellTime: 0,
    };
    writeTradeHistoryBySymbol(symbol, tradeHistory[symbol]);
  }
};

export const setPartialSellAmt = (symbol, amount) => {
  if (tradeHistory[symbol] != null) {
    tradeHistory[symbol].initialPartialSellAmt = amount;
    tradeHistory[symbol].partialSell = 1;
    tradeHistory[symbol].partialSellTime = Date.now();
    writeTradeHistoryBySymbol(symbol, tradeHistory[symbol]);
  } else {
    initTradeHistory(symbol);
    tradeHistory[symbol] = {
      ...tradeHistory[symbol],
      initialPartialSellAmt: amount,
      partialSell: 1,
      partialSellTime: Date.now(),
    };
    writeTradeHistoryBySymbol(symbol, tradeHistory[symbol]);
  }
};

export const increasePartialSellCount = async (symbol) => {
  if (tradeHistory[symbol] != null) {
    tradeHistory[symbol].partialSell += 1;
    tradeHistory[symbol].partialSellTime = Date.now();
  } else {
    initTradeHistory(symbol);
    tradeHistory[symbol] = {
      ...tradeHistory[symbol],
      partialSell: 1,
      partialSellTime: Date.now(),
    };
    writeTradeHistoryBySymbol(symbol, tradeHistory[symbol]);
  }
};

export const getPartialTradeHistory = async (symbol) => {
  if (tradeHistory[symbol] == null) {
    const dataFromFile = await readTradeHistory();
    const history = dataFromFile?.[symbol];

    if (history != null) {
      tradeHistory[symbol] = history;
    }
  }

  const history = tradeHistory[symbol];

  return {
    partialSell: history?.partialSell ?? 0,
    initialPartialSellAmt: history?.initialPartialSellAmt ?? 0,
    partialSellTime: history?.partialSellTime ?? 0,
  };
};

export const updatePartialSellInfo = async (symbol, positionAmt) => {
  const { PARTIAL_SELL_COUNTER } = getSetup();
  const { partialSell, initialPartialSellAmt, partialSellTime } =
    await getPartialTradeHistory(symbol);

  // 초기 분할 판매 시, 최초 포지션 금액 설정
  if (partialSell === 0) {
    let tickSize = getTickSize(symbol);
    const newInitialPartialSellAmt = (() => {
      const precision = getPrecisionFromTick(tickSize);
      const factor = Math.pow(10, precision);
      return (
        Math.floor((Math.abs(positionAmt) / PARTIAL_SELL_COUNTER) * factor) /
        factor
      );
    })();
    // 1회차 분할 판매 금액 = 전체 포지션 금액 / 분할 판매 횟수
    setPartialSellAmt(symbol, newInitialPartialSellAmt); // 초기 분할 판매 금액 저장 및 partialSell(counter) 1로 설정
    return true; // 초기 분할 판매 설정 완료
  } else if (
    partialSell + 1 === PARTIAL_SELL_COUNTER ||
    partialSell + 1 >= PARTIAL_SELL_COUNTER
  ) {
    return false; // 더 이상 분할 판매 안함 (최대 분할 판매 횟수 도달, 즉 포지션 완전 청산)
  } else {
    increasePartialSellCount(symbol); // partialSell(counter) 1 증가
    return true;
  }
};

export const getEntireTradeHistory = () => {
  return tradeHistory;
};

export const resetTradeHistory = (symbol) => {
  delete tradeHistory[symbol];
};

export const clearTradeHistoryBySymbol = async (symbol) => {
  await deleteTradeHistoryBySymbol(symbol);
  delete tradeHistory[symbol];
};

export const clearTradeHistoryBySymbols = async (symbols) => {
  for (const symbol of symbols) {
    await clearTradeHistoryBySymbol(symbol);
  }
};
