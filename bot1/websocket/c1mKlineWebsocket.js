import { WebSocket } from "ws";
import { Mutex } from "async-mutex";

import { deleteAllC1mKline, getC1mKline } from "../storage/klines.js";
import { getUSDTFuturesSymbols, loadC1mKline } from "../utils/fetchCoins.js";
import {
  checkOpenOrder,
  debugLog,
  reconnectWithDelay,
} from "../utils/utils.js";
import {
  clearSymbolMutex,
  getSymbolMutex,
  getTargetSymbols,
} from "../storage/symbols.js";
import { hasOpenOrder, hasPosition } from "../storage/userState.js";
import { openTrade } from "../trade/openTrade.js";
import { closeTrade } from "../trade/closeTrade.js";
import { isTradeSafeGuardOn } from "../storage/trade.js";

import { getSetup } from "../main/setupManager.js";
import { checkEntry } from "../positionProcessor/checkEntry.js";
import { cancelAllOpenOrdersBySymbols } from "../utils/positionUtils.js";
import { cleanUpPending24hSymbols } from "../utils/changeSymbolsUpdater.js";

// ------------------ 전역 변수 ------------------
let pauseFlag = false;

const wsConnections = [];
let isReconnecting1m = false;
let isUpdatingKline1m = false;

const messageQueue1m = [];
const firstRunMap = new Map();
const symbolLastUpdate = new Map();

let lastCheckTime = 0;

const positionMutex = new Mutex();

const STREAMS_PER_CONNECTION = 100;
const PING_BASE_OFFSET = 0;
const MINUTE_MS = 60_000;
const FIFTEEN_MINUTE_MS = 15 * MINUTE_MS;
const STRATEGY_ENTRY_ORDER_DELAY_MS = 750;

const getStrategyCandleInterval = () => {
  const { STRATEGY_MODE_0_CANDLE_MIN = "1m" } = getSetup();
  return STRATEGY_MODE_0_CANDLE_MIN;
};

const getIntervalMs = (interval) => {
  const match = String(interval).match(/^(\d+)([mhdw])$/);
  if (!match) return MINUTE_MS;

  const value = Number(match[1]);
  const unitMs = {
    m: MINUTE_MS,
    h: 60 * MINUTE_MS,
    d: 24 * 60 * MINUTE_MS,
    w: 7 * 24 * 60 * MINUTE_MS,
  }[match[2]];

  return value * unitMs;
};

const is15mCloseFromCandleOpenTime = (openTime, interval) => {
  return (openTime + getIntervalMs(interval)) % FIFTEEN_MINUTE_MS === 0;
};

// ------------------ 1) WS 메시지 큐 저장 ------------------
function handleMessage1m(raw) {
  const STRATEGY_MODE_0_CANDLE_MIN = getStrategyCandleInterval();

  try {
    const rawStr = raw.toString();

    if (!rawStr.includes('"k":{')) {
      const parsed = JSON.parse(rawStr);
      if (parsed.id !== undefined && Array.isArray(parsed.result)) {
        const actualSymbols = parsed.result.map((s) =>
          s.split("@")[0].toUpperCase(),
        );
        console.log(
          `\n📡 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WS 수신 중: ${actualSymbols.length}개`,
        );
        console.log(
          `👉 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WS 연결된 심볼: ${actualSymbols.join(", ")}`,
        );
      }
      return;
    }

    const parsed = JSON.parse(rawStr);
    const k = parsed?.data?.k;
    if (!k) return;

    const symbol = k.s;
    const timestamp = parsed.data.E;

    const lastTime = symbolLastUpdate.get(symbol) || 0;
    if (timestamp <= lastTime) return;

    symbolLastUpdate.set(symbol, timestamp);
    messageQueue1m.push(parsed);
  } catch (e) {
    console.error(`${STRATEGY_MODE_0_CANDLE_MIN} 메시지 파싱 오류:`, e);
  }
}

// ------------------ 2) 단일 WS 연결 생성 ------------------
function createSingleConnection(symbols, connectionIndex) {
  if (!symbols.length) return null;

  const STRATEGY_MODE_0_CANDLE_MIN = getStrategyCandleInterval();

  const streams = symbols
    .map((s) => `${s.toLowerCase()}@kline_${STRATEGY_MODE_0_CANDLE_MIN}`)
    .join("/");
  const ws = new WebSocket(
    `wss://fstream.asterdex.com/stream?streams=${streams}`,
  );

  let isAlive = true;
  let missedPongs = 0;
  ws.connectionIndex = connectionIndex;

  ws.on("pong", () => {
    isAlive = true;
    missedPongs = 0;
  });

  // 서버 ping 수신 시 alive 갱신
  ws.on("ping", () => {
    isAlive = true;
    missedPongs = 0;
  });

  // 120초 간격, PING_BASE_OFFSET + connectionIndex × 15초 시차
  let pingInterval;
  ws.pingInitTimeout = setTimeout(
    () => {
      pingInterval = setInterval(() => {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          clearInterval(pingInterval);
          return;
        }

        if (!isAlive) {
          missedPongs++;
          console.warn(
            `⚠️ 1m WS[${connectionIndex}] 응답 지연 (누락: ${missedPongs}/2)`,
          );

          if (missedPongs >= 2) {
            console.error(
              `❌ 1m WS[${connectionIndex}] 2회 연속 응답 실패 → 강제 종료`,
            );
            ws.terminate();
          }
        } else {
          isAlive = false;
          ws.ping();
        }
      }, 120_000);
      ws.pingInterval = pingInterval;
    },
    PING_BASE_OFFSET + connectionIndex * 15_000,
  );

  ws.on("open", () => {
    console.log(
      `✅ 1m WS[${connectionIndex}] 연결됨 (${symbols.length}개 심볼)`,
    );
  });

  ws.on("message", handleMessage1m);

  ws.on("close", (code, reason) => {
    const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();

    console.warn(
      `⚠️ ${STRATEGY_MODE_0_CANDLE_MIN} WS[${connectionIndex}] 종료 (code: ${code}, reason: ${reason?.toString() || "없음"})`,
    );

    if (ws.pingInitTimeout) clearTimeout(ws.pingInitTimeout);
    if (ws.pingInterval) clearInterval(ws.pingInterval);

    if (!isReconnecting1m) {
      reconnectWithDelay(
        () => {
          try {
            const allSymbols = getTargetSymbols();
            const symbolChunks = chunkArray(allSymbols, STREAMS_PER_CONNECTION);

            if (symbolChunks[connectionIndex]) {
              const symbolsToReconnect = symbolChunks[connectionIndex];

              // WS 먼저 재연결
              const newWs = createSingleConnection(
                symbolsToReconnect,
                connectionIndex,
              );
              wsConnections[connectionIndex] = newWs;

              // kline 갱신은 백그라운드
              if (!isUpdatingKline1m) {
                isUpdatingKline1m = true;
                (async () => {
                  try {
                    for (const s of symbolsToReconnect) {
                      await new Promise((res) => setTimeout(res, 500));
                      await loadC1mKline([s]);
                    }
                  } catch (err) {
                    console.error(
                      `${STRATEGY_MODE_0_CANDLE_MIN} 백그라운드 캔들 업데이트 에러:`,
                      err.message,
                    );
                  } finally {
                    isUpdatingKline1m = false;
                  }
                })();
              }
            }
          } catch (err) {
            console.error(
              `${STRATEGY_MODE_0_CANDLE_MIN} WS[${connectionIndex}] 재연결 실패:`,
              err,
            );
          }
        },
        5000 + connectionIndex * 1000,
      );
    }
  });

  ws.on("error", (err) => {
    const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();

    console.error(
      `❌ ${STRATEGY_MODE_0_CANDLE_MIN} WS[${connectionIndex}] 오류:`,
      err.message,
    );
    ws.close();
  });

  return ws;
}

// ------------------ 3) 여러 WS 연결 생성 ------------------
function createMultipleStreams(symbols) {
  closeAllConnections();
  const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();
  const symbolChunks = chunkArray(symbols, STREAMS_PER_CONNECTION);

  console.log(
    `📡 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WS 시작: 총 ${symbols.length}개 심볼 → ${symbolChunks.length}개 연결로 분산`,
  );
  console.log(
    `📡 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WS 연결된 심볼: ${symbols.join(", ")}`,
  );

  symbolChunks.forEach((chunk, index) => {
    setTimeout(() => {
      const ws = createSingleConnection(chunk, index);
      if (ws) wsConnections.push(ws);
    }, index * 1000);
  });
}

// ------------------ 4) 배열 청크 분할 유틸 ------------------
function chunkArray(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

// ------------------ 5) 모든 연결 종료 ------------------
function closeAllConnections() {
  wsConnections.forEach((ws) => {
    if (!ws) return;
    if (ws.pingInitTimeout) clearTimeout(ws.pingInitTimeout);
    if (ws.pingInterval) clearInterval(ws.pingInterval);
    if (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CONNECTING
    ) {
      ws.close();
    }
  });
  wsConnections.length = 0;
  messageQueue1m.length = 0;
  symbolLastUpdate.clear();
}

// ------------------ 6) 메시지 큐 처리 ------------------
async function processQueueBatch1m() {
  if (!messageQueue1m.length) return;

  const batch = messageQueue1m.splice(0, messageQueue1m.length);

  const latestBySymbol = new Map();
  for (const parsed of batch) {
    if (!parsed?.data?.k) continue;
    const symbol = parsed.data.k.s;
    const timestamp = parsed.data.E;

    const existing = latestBySymbol.get(symbol);
    if (!existing || timestamp > existing.timestamp) {
      latestBySymbol.set(symbol, { parsed, timestamp });
    }
  }

  // 1) kline 업데이트 + SR/C1d 갱신
  const canceledOpenOrderSymbols = [];
  for (const { parsed } of latestBySymbol.values()) {
    const { k } = parsed.data;
    const symbol = k.s;

    const high = +k.h;
    const low = +k.l;
    const open = +k.o;
    const close = +k.c;
    const volume = +k.v;
    const isClosed = k.x;
    const openTime = +k.t;

    const c1mKline = getC1mKline(symbol);
    if (!c1mKline) continue;

    const idx = c1mKline.highs.length - 1;
    const lastOpenTime = c1mKline.timeStamps[idx];

    if (openTime === lastOpenTime) {
      c1mKline.highs[idx] = high;
      c1mKline.lows[idx] = low;
      c1mKline.opens[idx] = open;
      c1mKline.closes[idx] = close;
      c1mKline.volumes[idx] = volume;
      c1mKline.timeStamps[idx] = openTime;
    } else if (openTime > lastOpenTime) {
      c1mKline.highs.shift();
      c1mKline.highs.push(high);
      c1mKline.lows.shift();
      c1mKline.lows.push(low);
      c1mKline.opens.shift();
      c1mKline.opens.push(open);
      c1mKline.closes.shift();
      c1mKline.closes.push(close);
      c1mKline.volumes.shift();
      c1mKline.volumes.push(volume);
      c1mKline.timeStamps.shift();
      c1mKline.timeStamps.push(openTime);
    }

    if (isClosed) {
      const hasOpenOrd = hasOpenOrder(symbol);
      if (hasOpenOrd) {
        await cancelAllOpenOrdersBySymbols([symbol]);
        canceledOpenOrderSymbols.push(symbol);
      }
    }
  }

  if (canceledOpenOrderSymbols.length) {
    await cleanUpPending24hSymbols(canceledOpenOrderSymbols);
  }
  //1780023240000

  // 2) 포지션/진입/청산 처리
  for (const { parsed } of latestBySymbol.values()) {
    const { k } = parsed.data;
    const isClosed = k.x;
    const symbol = k.s;
    const close = +k.c;
    const openTime = +k.t;
    const c1mKline = getC1mKline(symbol);

    if (!c1mKline) continue;

    const hasPos = hasPosition(symbol);
    const {
      STRATEGY_MODE = 0,
      STRATEGY_MODE_0_CANDLE_MIN = "1m",
    } = getSetup();

    if (!hasPos) {
      // 캔들이 닫힐때 만 이전 캐들 판단해서 진입
      if (!isClosed) {
        debugLog(
          `${symbol} → ${STRATEGY_MODE_0_CANDLE_MIN} 캔들 미확정, 진입 판단 스킵`,
        );
        continue;
      }

      if (
        [2, 3].includes(STRATEGY_MODE) &&
        !is15mCloseFromCandleOpenTime(openTime, STRATEGY_MODE_0_CANDLE_MIN)
      ) {
        debugLog(`${symbol} Strategy${STRATEGY_MODE}: 15분봉 마감 대기`);
        continue;
      }

      if (isTradeSafeGuardOn(symbol)) {
        debugLog(`${symbol} → SafeGuard 활성화 (진행중 주문 있음)`);
        continue;
      }

      const entryRes = (await checkEntry(symbol)) ?? {
        pass: null,
        volumeTrend: null,
        info: null,
      };

      if (!entryRes.pass) {
        debugLog(`${symbol} → entry 조건 실패`, entryRes);
        continue;
      }

      const mutex = getSymbolMutex(symbol);
      await mutex.runExclusive(async () => {
        if (hasPosition(symbol)) return;
        if (hasOpenOrder(symbol)) return;

        await positionMutex.runExclusive(async () => {
          if (isTradeSafeGuardOn(symbol)) return;

          try {
            const openResult = await openTrade({
              symbol,
              latestPrice: close,
              volumeTrend: entryRes.volumeTrend,
              info: entryRes.info,
            });
            if (
              openResult &&
              [2, 3].includes(STRATEGY_MODE) &&
              STRATEGY_ENTRY_ORDER_DELAY_MS > 0
            ) {
              await new Promise((res) =>
                setTimeout(res, STRATEGY_ENTRY_ORDER_DELAY_MS),
              );
            }
          } catch (err) {
            console.error(`🛑 ${symbol} 진입 거래 에러:`, err);
          }
        });
      });

      continue;
    }

    await positionMutex.runExclusive(async () => {
      if (!hasPosition(symbol)) return;

      try {
        await closeTrade({
          symbol,
          latestPrice: close,
          isSignalClosed: isClosed,
        });
      } catch (err) {
        console.error(`🛑 ${symbol} DCA 및 청산 거래 에러:`, err);
      }
    });
  }
}

// ------------------ 7) 큐 루프 시작 ------------------
let isQueueRunning1m = false;
function startQueueProcessor1m() {
  if (isQueueRunning1m) return;
  const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();
  isQueueRunning1m = true;
  async function loop() {
    try {
      await processQueueBatch1m();
    } catch (err) {
      console.error(`${STRATEGY_MODE_0_CANDLE_MIN} QueueProcessor 에러:`, err);
    }
    setTimeout(loop, 300);
  }
  loop();
}

// ------------------ 8) WS 시작 ------------------
export async function startC1mKlineWebsocket() {
  let symbols = getTargetSymbols();
  symbols = symbols.length ? symbols : await getUSDTFuturesSymbols();
  const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();
  console.log(`\n🚀 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WebSocket 초기화 시작`);
  console.log(`📊 총 심볼 수: ${symbols.length}개`);

  for (let i = 0; i < symbols.length; i++) {
    const s = symbols[i];
    if (!getC1mKline(s)) {
      await new Promise((res) => setTimeout(res, 100));
      await loadC1mKline([s]);
    }

    if ((i + 1) % Math.ceil(symbols.length / 10) === 0) {
      console.log(
        `📊 ${STRATEGY_MODE_0_CANDLE_MIN} Kline 로딩 진행률: ${Math.round(((i + 1) / symbols.length) * 100)}%`,
      );
    }
  }

  console.log(`✅ ${STRATEGY_MODE_0_CANDLE_MIN} 초기 Kline 로딩 완료`);

  if (wsConnections.length === 0) {
    createMultipleStreams(symbols);
    startQueueProcessor1m();
  } else {
    console.log("⚠️ 기존 연결 종료 후 재시작");
    closeAllConnections();
    clearSymbolMutex();
    createMultipleStreams(symbols);
  }
}

export async function restartC1mKlineWebsocket() {
  const STRATEGY_MODE_0_CANDLE_MIN = getStrategyCandleInterval();
  console.log(`🔄 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WebSocket 재시작`);

  closeAllConnections();
  clearSymbolMutex();
  deleteAllC1mKline();

  await startC1mKlineWebsocket();
}

// ------------------ 9) 정리 함수 ------------------
export function closeC1mKlineWebsocket() {
  const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();
  console.log(
    `🔌 ${STRATEGY_MODE_0_CANDLE_MIN} Kline WebSocket 모든 연결 종료`,
  );
  closeAllConnections();
}

// ------------------ 특정 심볼 구독 ------------------
export function subscribeC1m(symbol) {
  const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();
  const msg = JSON.stringify({
    method: "SUBSCRIBE",
    params: [`${symbol.toLowerCase()}@kline_${STRATEGY_MODE_0_CANDLE_MIN}`],
    id: Date.now(),
  });
  const activeWs = wsConnections.find((ws) => ws && ws.readyState === 1);
  if (activeWs) activeWs.send(msg);
}

// ------------------ 특정 심볼 구독 취소 ------------------
export function unsubscribeC1m(symbol) {
  const { STRATEGY_MODE_0_CANDLE_MIN } = getSetup();
  const msg = JSON.stringify({
    method: "UNSUBSCRIBE",
    params: [`${symbol.toLowerCase()}@kline_${STRATEGY_MODE_0_CANDLE_MIN}`],
    id: Date.now(),
  });
  wsConnections.forEach((ws) => {
    if (ws && ws.readyState === 1) ws.send(msg);
  });
}

// ------------------ 구독된 심볼 체크 ------------------
export function checkSubscriptions1m() {
  const msg = JSON.stringify({ method: "LIST_SUBSCRIPTIONS", id: Date.now() });
  wsConnections.forEach((ws) => {
    if (ws && ws.readyState === 1) ws.send(msg);
  });
}
