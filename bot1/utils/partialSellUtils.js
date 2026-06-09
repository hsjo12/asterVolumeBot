import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getSetup } from "../main/setupManager.js";
import { getPosition, getPositionSymbols } from "../storage/userState.js";
import { client, getTotalAccountUSDT } from "./client.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SETUP_FILE_PATH = path.join(__dirname, "../main/setup.json5");
import {
  clearAllPositionState,
  getLotSize,
  roundQuantity,
} from "./positionUtils.js";
import {
  addTradeSafeGuard,
  deleteTradeSafeGuard,
  isTradeSafeGuardOn,
} from "../storage/trade.js";
import { getPrecisionFromTick } from "./utils.js";
import {
  getSafeAccountInformation,
  getSafePositionInformation,
} from "./fetchUserInfo.js";

// { symbol: { initialAmt: 90, counter: 0, lastSellTime: 0 } }
const partialSellAllState = {};
const partialSellSelectedState = {};

let partialSellAllTimer = null;
let partialSellSelectedTimer = null;
let isPartialSellAllRunning = false;
let isPartialSellSelectedRunning = false;

const BATCH_SIZE = 5;

async function getPositionSymbolsWithFallback() {
  try {
    const { IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL } = getSetup();

    if (!IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL) {
      const symbols = getPositionSymbols();
      if (symbols.length > 0) return symbols;
    }

    const positionInfo = await getSafePositionInformation(
      IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL,
    );

    return positionInfo
      .filter((p) => parseFloat(p.positionAmt) !== 0)
      .map((p) => p.symbol);
  } catch (error) {
    console.error("❌ 포지션 API 백업 조회 실패:", error.message);
    return [];
  }
}

async function buildBatchOrders(symbols, stateMap, counter, coolTimeSec) {
  const now = Date.now();
  const batchOrders = [];
  const lastRoundSymbols = new Set();
  const counterMap = {};

  const { IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL } = getSetup();
  let positionInfoMap = null;
  if (IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL) {
    const positionInfo = await getSafePositionInformation(true);
    positionInfoMap = new Map(
      positionInfo
        .filter((p) => parseFloat(p.positionAmt) !== 0)
        .map((p) => [
          p.symbol,
          {
            positionAmt: parseFloat(p.positionAmt),
            positionSide: parseFloat(p.positionAmt) > 0 ? "LONG" : "SHORT",
          },
        ]),
    );
  }

  for (const symbol of symbols) {
    if (isTradeSafeGuardOn(symbol)) continue;

    const position = positionInfoMap
      ? positionInfoMap.get(symbol)
      : getPosition(symbol);
    if (!position) continue;

    const { positionAmt, positionSide } = position;

    const stepSize = await getLotSize(symbol);

    if (!stateMap[symbol]) {
      const initialAmt = roundQuantity(
        Math.abs(positionAmt) / counter,
        stepSize,
      );
      stateMap[symbol] = {
        initialAmt,
        totalCounter: initialAmt > 0 ? counter : 1,
        counter: 0,
        lastSellTime: 0,
      };
    }

    const state = stateMap[symbol];

    if (state.lastSellTime + coolTimeSec * 1000 > now) continue;
    if (state.counter >= state.totalCounter) continue;

    const isLastRound = state.counter + 1 >= state.totalCounter;
    const finalQty = roundQuantity(
      isLastRound
        ? Math.abs(positionAmt)
        : Math.min(state.initialAmt, Math.abs(positionAmt)),
      stepSize,
    );
    if (finalQty <= 0) continue;

    batchOrders.push({
      symbol,
      side: positionSide === "LONG" ? "SELL" : "BUY",
      type: "MARKET",
      quantity: String(finalQty),
      reduceOnly: "true",
    });

    state.counter++;
    state.lastSellTime = now;

    if (state.counter >= state.totalCounter) {
      lastRoundSymbols.add(symbol);
    }

    counterMap[symbol] = { current: state.counter, total: state.totalCounter };
  }

  return { batchOrders, lastRoundSymbols, counterMap };
}

async function placeBatchOrders(
  batchOrders,
  lastRoundSymbols,
  counterMap,
  label,
) {
  for (let i = 0; i < batchOrders.length; i += BATCH_SIZE) {
    const chunk = batchOrders.slice(i, i + BATCH_SIZE);
    const chunkSymbols = chunk.map((o) => o.symbol);

    chunkSymbols.forEach(addTradeSafeGuard);
    try {
      await client.placeMultipleOrders(JSON.stringify(chunk));

      for (const symbol of chunkSymbols) {
        const { current, total } = counterMap[symbol] ?? {};
        console.log(
          `✅ [${label}] 분할 판매 완료 (${current}/${total}) : ${symbol}`,
        );

        if (lastRoundSymbols.has(symbol)) {
          await clearAllPositionState(symbol);
          console.log(
            `🧹 [${label}] ${symbol} 마지막 분할 판매 → 포지션 상태 초기화`,
          );
        }
      }
    } catch (err) {
      console.error(
        `❌ [${label}] 분할 판매 실패:`,
        err?.response?.data || err.message,
      );
    } finally {
      chunkSymbols.forEach(deleteTradeSafeGuard);
    }
  }
}

function cleanUpState(stateMap, currentSymbols) {
  for (const symbol of Object.keys(stateMap)) {
    if (!currentSymbols.includes(symbol)) {
      delete stateMap[symbol];
    }
  }
}

// ─────────────────────────────────────
// 일괄 분할 판매
// ─────────────────────────────────────
export async function startPartialSellForAllPosition() {
  if (isPartialSellAllRunning) return;
  isPartialSellAllRunning = true;

  try {
    const {
      ENABLE_PARTIAL_SELL_FOR_ALL_POSITIONS,
      PARTIAL_SELL_COUNTER_FOR_ALL_POSITIONS,
      PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS,
      PARTIAL_SELL_EXCLUDED_COIN_LIST,
    } = getSetup();

    if (!ENABLE_PARTIAL_SELL_FOR_ALL_POSITIONS) return;

    const currentSymbols = await getPositionSymbolsWithFallback();
    const targets = currentSymbols.filter(
      (symbol) => !PARTIAL_SELL_EXCLUDED_COIN_LIST.includes(symbol),
    );

    cleanUpState(partialSellAllState, currentSymbols);

    const { batchOrders, lastRoundSymbols, counterMap } =
      await buildBatchOrders(
        targets,
        partialSellAllState,
        PARTIAL_SELL_COUNTER_FOR_ALL_POSITIONS,
        PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS,
      );

    if (batchOrders.length > 0) {
      await placeBatchOrders(batchOrders, lastRoundSymbols, counterMap, "일괄");
    }

    partialSellAllTimer = setTimeout(
      startPartialSellForAllPosition,
      PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS * 1000,
    );
  } finally {
    isPartialSellAllRunning = false;
  }
}

export function stopPartialSellForAllPosition() {
  if (partialSellAllTimer) {
    clearTimeout(partialSellAllTimer);
    partialSellAllTimer = null;
  }
}

// ─────────────────────────────────────
// 개별 분할 판매
// ─────────────────────────────────────
export async function startPartialSellForSelectedPosition() {
  if (isPartialSellSelectedRunning) return;
  isPartialSellSelectedRunning = true;

  try {
    const {
      ENABLE_PARTIAL_SELL_FOR_SELECTED_POSITIONS,
      PARTIAL_SELL_COUNTER_FOR_SELECTED_POSITIONS,
      PARTIAL_SELL_COOL_TIME_FOR_SELECTED_POSITIONS,
      PARTIAL_SELL_SELECTED_COIN_LIST,
      PARTIAL_SELL_EXCLUDED_COIN_LIST,
    } = getSetup();

    if (!ENABLE_PARTIAL_SELL_FOR_SELECTED_POSITIONS) return;

    const currentSymbols = await getPositionSymbolsWithFallback();
    const targets = PARTIAL_SELL_SELECTED_COIN_LIST.filter(
      (s) =>
        currentSymbols.includes(s) &&
        !PARTIAL_SELL_EXCLUDED_COIN_LIST.includes(s),
    );

    cleanUpState(partialSellSelectedState, currentSymbols);

    const { batchOrders, lastRoundSymbols, counterMap } =
      await buildBatchOrders(
        targets,
        partialSellSelectedState,
        PARTIAL_SELL_COUNTER_FOR_SELECTED_POSITIONS,
        PARTIAL_SELL_COOL_TIME_FOR_SELECTED_POSITIONS,
      );

    if (batchOrders.length > 0) {
      await placeBatchOrders(batchOrders, lastRoundSymbols, counterMap, "개별");
    }

    partialSellSelectedTimer = setTimeout(
      startPartialSellForSelectedPosition,
      PARTIAL_SELL_COOL_TIME_FOR_SELECTED_POSITIONS * 1000,
    );
  } finally {
    isPartialSellSelectedRunning = false;
  }
}

export function stopPartialSellForSelectedPosition() {
  if (partialSellSelectedTimer) {
    clearTimeout(partialSellSelectedTimer);
    partialSellSelectedTimer = null;
  }
}

// ─────────────────────────────────────
// ROI 트리거 전용 일괄 분할 매도
// ─────────────────────────────────────
const roiTriggeredSellState = {};
let roiTriggeredSellTimer = null;
let isRoiTriggeredSellRunning = false;

async function runRoiTriggeredSell(targetSymbols, onComplete) {
  if (isRoiTriggeredSellRunning) return;
  isRoiTriggeredSellRunning = true;

  try {
    const {
      PARTIAL_SELL_COUNTER_FOR_ALL_POSITIONS,
      PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS,
    } = getSetup();

    const allSymbols = await getPositionSymbolsWithFallback();
    const remainingTargets = targetSymbols.filter((s) =>
      allSymbols.includes(s),
    );

    if (remainingTargets.length === 0) {
      console.log(`✅ ROI 트리거 일괄 분할 매도 완료`);
      onComplete?.();
      return;
    }

    cleanUpState(roiTriggeredSellState, remainingTargets);

    const { batchOrders, lastRoundSymbols, counterMap } =
      await buildBatchOrders(
        remainingTargets,
        roiTriggeredSellState,
        PARTIAL_SELL_COUNTER_FOR_ALL_POSITIONS,
        PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS,
      );

    if (batchOrders.length > 0) {
      await placeBatchOrders(
        batchOrders,
        lastRoundSymbols,
        counterMap,
        "타겟 ROI 달성",
      );
    }

    roiTriggeredSellTimer = setTimeout(
      () => runRoiTriggeredSell(targetSymbols, onComplete),
      PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS * 1000,
    );
  } finally {
    isRoiTriggeredSellRunning = false;
  }
}

// ─────────────────────────────────────
// ROI 목표치 모니터링
// ─────────────────────────────────────
let partialSellAllByTargetRoiTimer = null;
let isPartialSellAllByTargetRoiRunning = false;
let roiSellActive = false;

export async function startPartialSellAllByTargetRoi() {
  if (isPartialSellAllByTargetRoiRunning) return;
  isPartialSellAllByTargetRoiRunning = true;

  try {
    const {
      PARTIAL_SELL_TARGET_ROI_PERCENT_FOR_ALL,
      PARTIAL_SELL_EXCLUDED_COIN_LIST,
      IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL,
    } = getSetup();

    if (!PARTIAL_SELL_TARGET_ROI_PERCENT_FOR_ALL) return;

    if (!roiSellActive) {
      const data = await getSafeAccountInformation(
        IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL,
      );
      const active = data.positions.filter(
        (p) =>
          parseFloat(p.positionAmt) !== 0 &&
          !PARTIAL_SELL_EXCLUDED_COIN_LIST.includes(p.symbol),
      );

      if (active.length > 0) {
        const totalUnPnl = active.reduce(
          (s, p) => s + parseFloat(p.unrealizedProfit),
          0,
        );
        const totalMargin = active.reduce(
          (s, p) => s + parseFloat(p.initialMargin),
          0,
        );
        const roi = totalMargin > 0 ? (totalUnPnl / totalMargin) * 100 : 0;

        if (roi >= PARTIAL_SELL_TARGET_ROI_PERCENT_FOR_ALL) {
          const symbols = active.map((p) => p.symbol);
          console.log(`🎯 ROI ${roi.toFixed(2)}% 달성 → 일괄 분할 매도 시작`);
          roiSellActive = true;
          runRoiTriggeredSell(symbols, () => {
            roiSellActive = false;
            console.log(`✅ ROI 트리거 매도 완료 → ROI 모니터링 재시작`);
          });
        }
      }
    }

    partialSellAllByTargetRoiTimer = setTimeout(
      startPartialSellAllByTargetRoi,
      60 * 1000,
    );
  } finally {
    isPartialSellAllByTargetRoiRunning = false;
  }
}

export function stopPartialSellAllByTargetRoi() {
  if (partialSellAllByTargetRoiTimer) {
    clearTimeout(partialSellAllByTargetRoiTimer);
    partialSellAllByTargetRoiTimer = null;
  }
  if (roiTriggeredSellTimer) {
    clearTimeout(roiTriggeredSellTimer);
    roiTriggeredSellTimer = null;
  }
  roiSellActive = false;
}

// ─────────────────────────────────────
// TOTAL USDT  트리거 전용 일괄 분할 매도
// ─────────────────────────────────────
const usdtTriggeredSellState = {};
let usdtTriggeredSellTimer = null;
let isUsdtTriggeredSellRunning = false;

async function runUsdtTriggeredSell(targetSymbols, onComplete) {
  if (isUsdtTriggeredSellRunning) return;
  isUsdtTriggeredSellRunning = true;

  try {
    const {
      PARTIAL_SELL_COUNTER_FOR_ALL_POSITIONS,
      PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS,
    } = getSetup();

    const allSymbols = await getPositionSymbolsWithFallback();
    const remainingTargets = targetSymbols.filter((s) =>
      allSymbols.includes(s),
    );

    if (remainingTargets.length === 0) {
      console.log(`✅ USDT 트리거 일괄 분할 매도 완료`);
      onComplete?.();
      return;
    }

    cleanUpState(usdtTriggeredSellState, remainingTargets);

    const { batchOrders, lastRoundSymbols, counterMap } =
      await buildBatchOrders(
        remainingTargets,
        usdtTriggeredSellState,
        PARTIAL_SELL_COUNTER_FOR_ALL_POSITIONS,
        PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS,
      );

    if (batchOrders.length > 0) {
      await placeBatchOrders(
        batchOrders,
        lastRoundSymbols,
        counterMap,
        "타겟 USDT 달성",
      );
    }

    usdtTriggeredSellTimer = setTimeout(
      () => runUsdtTriggeredSell(targetSymbols, onComplete),
      PARTIAL_SELL_COOL_TIME_FOR_ALL_POSITIONS * 1000,
    );
  } finally {
    isUsdtTriggeredSellRunning = false;
  }
}
// ─────────────────────────────────────
// TOTAL USDT 목표치 모니터링
// ─────────────────────────────────────
let partialSellAllByTargetUsdtTimer = null;
let isPartialSellAllByTargetUsdtRunning = false;
let usdtSellActive = false;

export async function startPartialSellAllByTargetUsdt() {
  if (isPartialSellAllByTargetUsdtRunning) return;
  isPartialSellAllByTargetUsdtRunning = true;

  try {
    const {
      PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL,
      PARTIAL_SELL_EXCLUDED_COIN_LIST,
      IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL,
    } = getSetup();

    if (!PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL) return;

    if (!usdtSellActive) {
      const { totalUSDT } = await getTotalAccountUSDT();

      if (totalUSDT >= PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL) {
        const positionInfo = await getSafePositionInformation(
          IGNORE_EXCLUDED_COIN_LIST_FOR_PARTIAL_SELL,
        );
        const symbols = positionInfo
          .filter(
            (p) =>
              parseFloat(p.positionAmt) !== 0 &&
              !PARTIAL_SELL_EXCLUDED_COIN_LIST.includes(p.symbol),
          )
          .map((p) => p.symbol);

        if (symbols.length > 0) {
          console.log(
            `🎯 총 USDT ${totalUSDT.toFixed(2)} ≥ ${PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL} 달성 → 일괄 분할 매도 시작`,
          );
          usdtSellActive = true;
          runUsdtTriggeredSell(symbols, () => {
            usdtSellActive = false;
            const { PARTIAL_SELL_TARGET_TOTAL_USDT_INCREASE_PERCENT } =
              getSetup();
            if (PARTIAL_SELL_TARGET_TOTAL_USDT_INCREASE_PERCENT) {
              const newTarget = Math.round(
                PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL *
                  (1 + PARTIAL_SELL_TARGET_TOTAL_USDT_INCREASE_PERCENT / 100),
              );
              try {
                const content = fs.readFileSync(SETUP_FILE_PATH, "utf8");
                const updated = content.replace(
                  /(PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL\s*:\s*)\S+/,
                  `$1${newTarget},`,
                );
                fs.writeFileSync(SETUP_FILE_PATH, updated, "utf8");
                console.log(
                  `📈 USDT 타겟 갱신: ${PARTIAL_SELL_TARGET_TOTAL_USDT_FOR_ALL} → ${newTarget}`,
                );
              } catch (err) {
                console.error(`❌ USDT 타겟 파일 쓰기 실패:`, err.message);
              }
            }
            console.log(`✅ USDT 트리거 매도 완료 → USDT 모니터링 재시작`);
          });
        }
      }
    }

    partialSellAllByTargetUsdtTimer = setTimeout(
      startPartialSellAllByTargetUsdt,
      60 * 1000,
    );
  } finally {
    isPartialSellAllByTargetUsdtRunning = false;
  }
}

export function stopPartialSellAllByTargetUsdt() {
  if (partialSellAllByTargetUsdtTimer) {
    clearTimeout(partialSellAllByTargetUsdtTimer);
    partialSellAllByTargetUsdtTimer = null;
  }
  if (usdtTriggeredSellTimer) {
    clearTimeout(usdtTriggeredSellTimer);
    usdtTriggeredSellTimer = null;
  }
  usdtSellActive = false;
}
