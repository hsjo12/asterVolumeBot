import fs from "fs";
import JSON5 from "json5";
import chokidar from "chokidar";
import path from "path";
import { fileURLToPath } from "url";

import {
  initLeverageAndMarginTypes,
  getUSDTFuturesSymbols,
} from "../utils/fetchCoins.js";
import { removeSymbolsFromTrading } from "../utils/symbolCleanup.js";
import { addNewSymbols } from "../utils/symbolAdd.js";
import { getTargetSymbols } from "../storage/symbols.js";
import { restartEntryKlineWebsocket } from "../websocket/entryKlineWebsocket.js";
import {
  getFutureUSDTBalance,
  getOpenOrderSortedTimeList,
  getPositionSymbols,
  getTotalOpenOrder,
} from "../storage/userState.js";

import {
  startPartialSellAllByTargetRoi,
  startPartialSellAllByTargetUsdt,
  startPartialSellForAllPosition,
  startPartialSellForSelectedPosition,
  stopPartialSellAllByTargetRoi,
  stopPartialSellAllByTargetUsdt,
  stopPartialSellForAllPosition,
  stopPartialSellForSelectedPosition,
} from "../utils/partialSellUtils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SETUP_FILE_PATH = path.join(__dirname, "setup.json5");

let setupData = {};

export function getSetup() {
  return setupData;
}

export function blockSymbolFromTrading(symbol) {
  const excluded = setupData.EXCLUDED_COIN_LIST ?? [];
  if (!excluded.includes(symbol)) {
    setupData.EXCLUDED_COIN_LIST = [...excluded, symbol];
  }
}

export function unblockSymbolFromTrading(symbol) {
  setupData.EXCLUDED_COIN_LIST = (setupData.EXCLUDED_COIN_LIST ?? []).filter(
    (excludedSymbol) => excludedSymbol !== symbol,
  );
}

export function loadSetupData() {
  try {
    const fileContent = fs.readFileSync(SETUP_FILE_PATH, "utf8");
    setupData = JSON5.parse(fileContent);
    console.log("✅ 설정 값 로드 완료");
  } catch (error) {
    console.error("❌ JSON5 파싱 에러 (오타 확인):", error.message);
  }
}

export function watchSetupData() {
  chokidar.watch(SETUP_FILE_PATH).on("change", async () => {
    const oldSetup = { ...setupData };
    loadSetupData();
    const { applyStoredTradingStops } = await import("../storage/status.js");
    await applyStoredTradingStops();

    // 변수가 바뀔때 마다 현재 메모리에 있는 포지션 로깅한다.
    const isPRINT = oldSetup.PRINT !== setupData.PRINT;
    if (isPRINT) {
      console.log(`\n🐞 [DEBUG_MODE 변경 감지] 현재 포지션 상태:`);

      const availableUSDT = getFutureUSDTBalance();
      const currentPositions = getPositionSymbols();
      const totalPositions = currentPositions.length;
      const totalOpenPositions = getTotalOpenOrder();
      const currentPositionCount = totalOpenPositions + totalPositions;
      const currentOpenPositions = getOpenOrderSortedTimeList();
      const currentOpenPositionSymbols = currentOpenPositions.map(
        (p) => p.symbol,
      );
      console.log(` - Available USDT: ${availableUSDT}`);
      console.log(
        ` - 현재 포지션 심볼: ${currentPositions.join(", ")} (${totalPositions}개)`,
      );

      console.log(
        ` - 현재 오픈 포지션 심볼 (시간순): ${currentOpenPositionSymbols.join(", ")} (${totalOpenPositions}개)`,
      );
    }

    // 1. 심볼변경 감지 -> 구독 및 취소
    const oldExcludedCoinList = oldSetup.EXCLUDED_COIN_LIST ?? [];
    const newExcludedCoinList = setupData.EXCLUDED_COIN_LIST ?? [];
    const addedToExcludedCoinList = newExcludedCoinList.filter(
      (symbol) => !oldExcludedCoinList.includes(symbol),
    );
    const removedFromExcludedCoinList = oldExcludedCoinList.filter(
      (symbol) => !newExcludedCoinList.includes(symbol),
    );
    const symbolUniverseKeys = [
      "TARGET_SYMBOLS",
      "INCLUDE_TOP_24H_CHANGE_SYMBOLS",
      "TOP_24H_CHANGE_SYMBOL_FROM",
      "TOP_24H_CHANGE_SYMBOL_TO",
      "INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS",
      "TOP_VOLUME_24H_CHANGE_SYMBOL_FROM",
      "TOP_VOLUME_24H_CHANGE_SYMBOL_TO",
    ];
    const isSymbolUniverseChanged = symbolUniverseKeys.some(
      (key) => JSON.stringify(oldSetup[key]) !== JSON.stringify(setupData[key]),
    );

    if (addedToExcludedCoinList.length > 0) {
      await removeSymbolsFromTrading(addedToExcludedCoinList);
    }

    if (isSymbolUniverseChanged) {
      const oldSymbols = getTargetSymbols();
      const newSymbols = await getUSDTFuturesSymbols(false); // false: 메모리 덮어쓰지 않고 배열만 반환

      const symbolsToRemove = oldSymbols.filter(
        (sym) => !newSymbols.includes(sym),
      );
      const symbolsToAdd = newSymbols.filter(
        (sym) => !oldSymbols.includes(sym),
      );

      // 1-1. 삭제(UNSUBSCRIBE) 로직
      if (symbolsToRemove.length > 0) {
        console.log(
          `\n✨ [설정 변경] 코인 거래 중단 감지 (${symbolsToRemove.length}개)`,
        );
        console.log(
          `\n✨ [설정 변경] 지정된 코인 거래 중단: ${symbolsToRemove.join(", ")}`,
        );
        await removeSymbolsFromTrading(symbolsToRemove);
      }

      // 1-2. 추가(SUBSCRIBE) 로직
      if (symbolsToAdd.length > 0) {
        console.log(
          `\n✨ [설정 변경] 새로운 코인 거래 시작 감지 (${symbolsToAdd.length}개)`,
        );
        console.log(
          `\n✨ [설정 변경] 지정된 코인 거래 시작: ${symbolsToAdd.join(", ")}`,
        );

        await addNewSymbols(symbolsToAdd);
      }
    }

    //
    const isEntryKlineChange =
      oldSetup.ENTRY_KLINE_INTERVAL !== setupData.ENTRY_KLINE_INTERVAL;

    if (isEntryKlineChange) {
      await restartEntryKlineWebsocket();
    }

    const isStopLossModeChanged =
      oldSetup.USE_ALGO_STOP_LOSS !== setupData.USE_ALGO_STOP_LOSS;
    const isAlgoStopLossPercentChanged =
      setupData.USE_ALGO_STOP_LOSS &&
      oldSetup.STOP_LOSS_PERCENT !== setupData.STOP_LOSS_PERCENT;

    if (isStopLossModeChanged || isAlgoStopLossPercentChanged) {
      try {
        const { renewOpenSL } = await import("../utils/fetchUserInfo.js");
        await renewOpenSL();
      } catch (error) {
        console.error(
          "❌ STOP_LOSS 설정 변경 후 SL 갱신 실패:",
          error?.response?.data || error?.message || error,
        );
      }
    }

    // 2. 일괄/개별/일괄 타겟 분할
    //2-1. 일괄 분할 판매 on/off 감지
    const wasAllEnabled = oldSetup.ENABLE_PARTIAL_SELL_FOR_ALL_POSITIONS;
    const isAllEnabled = setupData.ENABLE_PARTIAL_SELL_FOR_ALL_POSITIONS;
    if (!wasAllEnabled && isAllEnabled) startPartialSellForAllPosition();
    if (wasAllEnabled && !isAllEnabled) stopPartialSellForAllPosition();

    // 2-2. 개별 분할 판매 on/off 감지
    const wasSelectedEnabled =
      oldSetup.ENABLE_PARTIAL_SELL_FOR_SELECTED_POSITIONS;
    const isSelectedEnabled =
      setupData.ENABLE_PARTIAL_SELL_FOR_SELECTED_POSITIONS;
    if (!wasSelectedEnabled && isSelectedEnabled)
      startPartialSellForSelectedPosition();
    if (wasSelectedEnabled && !isSelectedEnabled)
      stopPartialSellForSelectedPosition();

    // 2-3. ROI 목표치 일괄 분할 판매 on/off 감지
    const wasRoiEnabled = oldSetup.PARTIAL_SELL_TARGET_ROI_PERCENT_FOR_ALL;
    const isRoiEnabled = setupData.PARTIAL_SELL_TARGET_ROI_PERCENT_FOR_ALL;
    // false or 0 -> 숫자
    if (!wasRoiEnabled && isRoiEnabled) startPartialSellAllByTargetRoi();
    // 숫자 -> false or 0
    if (wasRoiEnabled && !isRoiEnabled) stopPartialSellAllByTargetRoi();

    // 2-4. USDT 목표치 일괄 분할 판매 on/off 감지
    const wasUsdtEnabled = oldSetup.PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL;
    const isUsdtEnabled = setupData.PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL;
    if (!wasUsdtEnabled && isUsdtEnabled) startPartialSellAllByTargetUsdt();
    if (wasUsdtEnabled && !isUsdtEnabled) stopPartialSellAllByTargetUsdt();

    // 3. 레버리지 / 마진 변경 체크
    const isMarginChanged = oldSetup.MARGIN_TYPE !== setupData.MARGIN_TYPE;
    const isLeverageChanged = oldSetup.LEVERAGE !== setupData.LEVERAGE;
    const shouldSyncAllLeverageMargin = isMarginChanged || isLeverageChanged;
    const shouldSyncRemovedExcludedSymbols =
      !shouldSyncAllLeverageMargin && removedFromExcludedCoinList.length > 0;

    if (shouldSyncAllLeverageMargin || shouldSyncRemovedExcludedSymbols) {
      console.log(
        `✨ 레버리지/마진 적용 확인 (레버리지: ${setupData.LEVERAGE} / 마진: ${setupData.MARGIN_TYPE})`,
      );
      try {
        if (shouldSyncAllLeverageMargin) {
          await initLeverageAndMarginTypes({ symbols: getTargetSymbols() });
        } else {
          await initLeverageAndMarginTypes({
            symbols: removedFromExcludedCoinList.filter((symbol) =>
              getTargetSymbols().includes(symbol),
            ),
          });
        }
      } catch (error) {
        console.error("❌ 레버리지/마진 업데이트 실패:", error);
      }
    }

    // 4. Diff (변경된 항목 리스트) 출력
    const changedLogs = [];
    for (const key in setupData) {
      const oldVal = oldSetup[key];
      const newVal = setupData[key];

      const oldValStr = JSON.stringify(oldVal);
      const newValStr = JSON.stringify(newVal);

      if (oldValStr !== newValStr) {
        if (Array.isArray(oldVal) && Array.isArray(newVal)) {
          const oldValUnique = [...new Set(oldVal)];
          const newValUnique = [...new Set(newVal)];

          const added = newValUnique.filter(
            (item) => !oldValUnique.includes(item),
          );
          const removed = oldValUnique.filter(
            (item) => !newValUnique.includes(item),
          );

          if (added.length > 0 || removed.length > 0) {
            changedLogs.push(`  - ${key} 변경됨:`);
            if (added.length > 0) {
              changedLogs.push(`    ➕ 추가됨 : [ ${added.join(", ")} ]`);
            }
            if (removed.length > 0) {
              changedLogs.push(`    ➖ 삭제됨 : [ ${removed.join(", ")} ]`);
            }
          }
        } else {
          changedLogs.push(`  - ${key} : ${oldValStr} -> ${newValStr}`);
        }
      }
    }

    if (changedLogs.length > 0) {
      console.log(`\n✨ 내부 설정 핫 리로딩 완료!`);
      console.log(`[변경된 항목]\n${changedLogs.join("\n")}\n`);
    } else {
      console.log("✅ 변경된 항목이 없습니다.");
    }
  });
}
