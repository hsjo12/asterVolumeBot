import { Mutex } from "async-mutex";
import { getSetup } from "../main/setupManager.js";
import { getHourDifference } from "../utils/utils.js";

let targetSymbols = []; // ["ETHUSDT", "SOLUSDT"...]
export const setTargetSymbols = (symbols) => {
  targetSymbols = symbols;
};
export const getTargetSymbols = () => {
  return targetSymbols;
};

let tickStorage = {}; // {"ETHUSDT" : 0.01}
export const setTickSize = (_symbol, _tickSize) => {
  tickStorage[_symbol] = _tickSize;
};
export const getTickSize = (_symbol) => {
  return tickStorage[_symbol];
};

let minNotionalValue = {}; // {"ETHUSDT" : 0.01}
export const setMinNotionalValue = (_symbol, _minNotionalValue) => {
  minNotionalValue[_symbol] = _minNotionalValue;
};
export const getMinNotionalValue = (_symbol) => {
  return minNotionalValue[_symbol];
};

// 모든 레버리지 저장, 지정 LEVERAGE보다 작을 수 있어서
let leverage = {}; // {"ETHUSDT" : 100}
export const storeLeverage = (symbol, maxLeverage) => {
  leverage[symbol] = maxLeverage;
};
export const getLeverage = (symbol) => {
  const { LEVERAGE } = getSetup();

  return leverage[symbol] ?? LEVERAGE;
};

///////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////
// c1mKlineWebsocket.js, utils.js
const symbolMutexMap = new Map();

export function getSymbolMutex(symbol) {
  if (!symbolMutexMap.has(symbol)) {
    symbolMutexMap.set(symbol, new Mutex());
  }
  return symbolMutexMap.get(symbol);
}

export function clearSymbolMutex() {
  symbolMutexMap.clear();
}
