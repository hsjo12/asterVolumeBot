import { getSetup } from "../main/setupManager.js";
import { getTargetSymbols } from "../storage/symbols.js";
import { hasOpenOrder, hasPosition } from "../storage/userState.js";
import { addNewSymbols } from "./symbolAdd.js";
import { removeSymbolsFromTrading } from "./symbolCleanup.js";
import { getUSDTFuturesSymbols } from "./fetchCoins.js";

let isRefreshingChangeSymbols = false;
let refreshTimer = null;
const pendingRemovalSymbols = new Set();
const CHANGE_SYMBOLS_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

const getKstTimeText = () => {
  return new Date().toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour12: false,
  });
};

const formatSymbols = (symbols) => {
  return symbols.length ? symbols.join(", ") : "없음";
};

export async function reconcile24hChangeSymbols() {
  const {
    INCLUDE_TOP_24H_CHANGE_SYMBOLS = false,
    INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS = false,
  } = getSetup();
  if (!INCLUDE_TOP_24H_CHANGE_SYMBOLS && !INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS)
    return;
  if (isRefreshingChangeSymbols) return;

  isRefreshingChangeSymbols = true;
  try {
    const oldSymbols = getTargetSymbols();
    const newSymbols = await getUSDTFuturesSymbols(false);

    const removableSymbols = oldSymbols.filter(
      (symbol) => !newSymbols.includes(symbol),
    );
    const protectedSymbols = removableSymbols.filter(
      (symbol) => hasPosition(symbol) || hasOpenOrder(symbol),
    );
    protectedSymbols.forEach((symbol) => pendingRemovalSymbols.add(symbol));
    const symbolsToRemove = removableSymbols.filter(
      (symbol) => !protectedSymbols.includes(symbol),
    );
    const symbolsToAdd = newSymbols.filter(
      (symbol) => !oldSymbols.includes(symbol),
    );
    symbolsToRemove.forEach((symbol) => pendingRemovalSymbols.delete(symbol));
    symbolsToAdd.forEach((symbol) => pendingRemovalSymbols.delete(symbol));

    if (!symbolsToAdd.length && !symbolsToRemove.length) {
      return;
    }

    console.log(
      `[${getKstTimeText()} KST] 1시간 주기 심볼 업데이트 \n` +
        `추가 심볼: ${formatSymbols(symbolsToAdd)}\n` +
        `삭제 심볼: ${formatSymbols(symbolsToRemove)}\n` +
        `삭제될 심볼 (포지션 정리 또는 오픈 주문 취소): ${formatSymbols(protectedSymbols)}`,
    );

    if (symbolsToRemove.length) {
      await removeSymbolsFromTrading(symbolsToRemove);
    }

    if (symbolsToAdd.length) {
      await addNewSymbols(symbolsToAdd);
    }
  } catch (error) {
    console.error(`❌ 심볼 변경 오류:`, error.message);
  } finally {
    isRefreshingChangeSymbols = false;
  }
}

export async function cleanUpPending24hSymbols(symbols) {
  const symbolsToRemove = [...new Set(symbols)].filter(
    (symbol) =>
      pendingRemovalSymbols.has(symbol) &&
      !hasPosition(symbol) &&
      !hasOpenOrder(symbol),
  );

  if (!symbolsToRemove.length) return;

  symbolsToRemove.forEach((symbol) => pendingRemovalSymbols.delete(symbol));
  await removeSymbolsFromTrading(symbolsToRemove);
}

export function start24hChangeSymbolsUpdater() {
  const {
    INCLUDE_TOP_24H_CHANGE_SYMBOLS = false,
    INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS = false,
  } = getSetup();

  if (
    (!INCLUDE_TOP_24H_CHANGE_SYMBOLS &&
      !INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS) ||
    refreshTimer
  )
    return;

  refreshTimer = setInterval(() => {
    reconcile24hChangeSymbols();
  }, CHANGE_SYMBOLS_REFRESH_INTERVAL_MS);
}
