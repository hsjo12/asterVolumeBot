import { WebSocket } from "ws";
import { Mutex } from "async-mutex";

import { deleteAllEntryKline, getEntryKline } from "../storage/klines.js";
import { getUSDTFuturesSymbols, loadEntryKline } from "../utils/fetchCoins.js";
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

// ------------------ 전역 변수 ------------------
let pauseFlag = false;

const wsConnections = [];
let isReconnecting = false;
let isUpdatingKline = false;

const messageQueue = [];
const firstRunMap = new Map();
const symbolLastUpdate = new Map();
const entrySignalAttemptMap = new Map();
const delayedEntryTimers = new Map();

let lastCheckTime = 0;

const positionMutex = new Mutex();

const STREAMS_PER_CONNECTION = 100;
const PING_BASE_OFFSET = 0;

const getEntryKlineInterval = () => {
  const { ENTRY_KLINE_INTERVAL = "1m" } = getSetup();
  return ENTRY_KLINE_INTERVAL;
};

const getEntrySignalOffsetMs = () => {
  const { ENTRY_SIGNAL_OFFSET_SECONDS = 0 } = getSetup();
  const seconds = Number(ENTRY_SIGNAL_OFFSET_SECONDS);
  return Number.isFinite(seconds) ? seconds * 1000 : 0;
};

// ------------------ 1) WS 메시지 큐 저장 ------------------
function handleMessage(raw) {
  const ENTRY_KLINE_INTERVAL = getEntryKlineInterval();

  try {
    const rawStr = raw.toString();

    if (!rawStr.includes('"k":{')) {
      const parsed = JSON.parse(rawStr);
      if (parsed.id !== undefined && Array.isArray(parsed.result)) {
        const actualSymbols = parsed.result.map((s) =>
          s.split("@")[0].toUpperCase(),
        );
        console.log(
          `\n📡 ${ENTRY_KLINE_INTERVAL} Kline WS 수신 중: ${actualSymbols.length}개`,
        );
        console.log(
          `👉 ${ENTRY_KLINE_INTERVAL} Kline WS 연결된 심볼: ${actualSymbols.join(", ")}`,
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
    messageQueue.push(parsed);
  } catch (e) {
    console.error(`${ENTRY_KLINE_INTERVAL} 메시지 파싱 오류:`, e);
  }
}

// ------------------ 2) 단일 WS 연결 생성 ------------------
function createSingleConnection(symbols, connectionIndex) {
  if (!symbols.length) return null;

  const ENTRY_KLINE_INTERVAL = getEntryKlineInterval();

  const streams = symbols
    .map((s) => `${s.toLowerCase()}@kline_${ENTRY_KLINE_INTERVAL}`)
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

  // 서버 ping 수신 시 alive 갱신 (3분 주기 Binance ping)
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
            `⚠️ ${ENTRY_KLINE_INTERVAL} WS[${connectionIndex}] 응답 지연 (누락: ${missedPongs}/2)`,
          );

          if (missedPongs >= 2) {
            console.error(
              `❌ ${ENTRY_KLINE_INTERVAL} WS[${connectionIndex}] 2회 연속 응답 실패 → 강제 종료`,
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
      `✅ ${ENTRY_KLINE_INTERVAL} WS[${connectionIndex}] 연결됨 (${symbols.length}개 심볼)`,
    );
  });

  ws.on("message", handleMessage);

  ws.on("close", (code, reason) => {
    const { ENTRY_KLINE_INTERVAL } = getSetup();

    console.warn(
      `⚠️ ${ENTRY_KLINE_INTERVAL} WS[${connectionIndex}] 종료 (code: ${code}, reason: ${reason?.toString() || "없음"})`,
    );

    if (ws.pingInitTimeout) clearTimeout(ws.pingInitTimeout);
    if (ws.pingInterval) clearInterval(ws.pingInterval);

    if (!isReconnecting) {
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
              if (!isUpdatingKline) {
                isUpdatingKline = true;
                (async () => {
                  try {
                    for (const s of symbolsToReconnect) {
                      await new Promise((res) => setTimeout(res, 500));
                      await loadEntryKline([s]);
                    }
                  } catch (err) {
                    console.error(
                      `${ENTRY_KLINE_INTERVAL} 백그라운드 캔들 업데이트 에러:`,
                      err.message,
                    );
                  } finally {
                    isUpdatingKline = false;
                  }
                })();
              }
            }
          } catch (err) {
            console.error(
              `${ENTRY_KLINE_INTERVAL} WS[${connectionIndex}] 재연결 실패:`,
              err,
            );
          }
        },
        5000 + connectionIndex * 1000,
      );
    }
  });

  ws.on("error", (err) => {
    const { ENTRY_KLINE_INTERVAL } = getSetup();

    console.error(
      `❌ ${ENTRY_KLINE_INTERVAL} WS[${connectionIndex}] 오류:`,
      err.message,
    );
    ws.close();
  });

  return ws;
}

// ------------------ 3) 여러 WS 연결 생성 ------------------
function createMultipleStreams(symbols) {
  closeAllConnections();
  const { ENTRY_KLINE_INTERVAL } = getSetup();
  const symbolChunks = chunkArray(symbols, STREAMS_PER_CONNECTION);

  console.log(
    `📡 ${ENTRY_KLINE_INTERVAL} Kline WS 시작: 총 ${symbols.length}개 심볼 → ${symbolChunks.length}개 연결로 분산`,
  );
  console.log(
    `📡 ${ENTRY_KLINE_INTERVAL} Kline WS 연결된 심볼: ${symbols.join(", ")}`,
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
  messageQueue.length = 0;
  symbolLastUpdate.clear();
  entrySignalAttemptMap.clear();
  for (const timer of delayedEntryTimers.values()) clearTimeout(timer);
  delayedEntryTimers.clear();
}

async function evaluateEntrySignal({ symbol, close, openTime, reason }) {
  const signalKey = `${symbol}:${openTime}`;
  if (entrySignalAttemptMap.has(signalKey)) return;
  entrySignalAttemptMap.set(signalKey, reason);

  if (hasPosition(symbol)) return;
  if (isTradeSafeGuardOn(symbol)) {
    debugLog(`${symbol} → SafeGuard 활성화 (진행중 주문 있음)`);
    return;
  }

  const entryRes = (await checkEntry(symbol)) ?? {
    pass: null,
    volumeTrend: null,
    info: null,
  };

  if (!entryRes.pass) {
    debugLog(`${symbol} → entry 조건 실패`, entryRes);
    return;
  }

  const mutex = getSymbolMutex(symbol);
  await mutex.runExclusive(async () => {
    if (hasPosition(symbol)) return;
    if (hasOpenOrder(symbol)) return;

    await positionMutex.runExclusive(async () => {
      if (isTradeSafeGuardOn(symbol)) return;

      try {
        await openTrade({
          symbol,
          latestPrice: close,
          volumeTrend: entryRes.volumeTrend,
          info: entryRes.info,
        });
      } catch (err) {
        console.error(`🛑 ${symbol} 진입 거래 에러:`, err);
      }
    });
  });
}

function scheduleDelayedEntrySignal({ symbol, close, openTime, delayMs }) {
  const timerKey = `${symbol}:${openTime}`;
  if (entrySignalAttemptMap.has(timerKey) || delayedEntryTimers.has(timerKey)) {
    return;
  }

  const timer = setTimeout(
    async () => {
      delayedEntryTimers.delete(timerKey);
      try {
        await evaluateEntrySignal({
          symbol,
          close,
          openTime,
          reason: "delayed",
        });
      } catch (err) {
        console.error(`🛑 ${symbol} 지연 진입 판단 에러:`, err);
      }
    },
    Math.max(0, delayMs),
  );

  delayedEntryTimers.set(timerKey, timer);
}

// ------------------ 6) 메시지 큐 처리 ------------------
function scheduleEntrySignalAt({ symbol, close, openTime, delayMs, reason }) {
  const timerKey = `${symbol}:${openTime}`;
  if (entrySignalAttemptMap.has(timerKey) || delayedEntryTimers.has(timerKey)) {
    return;
  }

  const timer = setTimeout(async () => {
    delayedEntryTimers.delete(timerKey);
    try {
      const entryKline = getEntryKline(symbol);
      const latestOpenTime = entryKline?.timeStamps?.at(-1);
      if (latestOpenTime !== openTime) return;

      await evaluateEntrySignal({
        symbol,
        close: entryKline?.closes?.at(-1) ?? close,
        openTime,
        reason,
      });
    } catch (err) {
      console.error(`${symbol} 예약 진입 판단 오류:`, err);
    }
  }, Math.max(0, delayMs));

  delayedEntryTimers.set(timerKey, timer);
}

async function processQueueBatch() {
  const currentTime = Date.now();
  if (currentTime - lastCheckTime >= 1000) {
    lastCheckTime = currentTime;
    await checkOpenOrder();
  }

  if (!messageQueue.length) return;

  const batch = messageQueue.splice(0, messageQueue.length);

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
  for (const { parsed } of latestBySymbol.values()) {
    const { k } = parsed.data;
    const symbol = k.s;

    const high = +k.h;
    const low = +k.l;
    const open = +k.o;
    const close = +k.c;
    const volume = +k.v;
    const openTime = +k.t;

    const entryKline = getEntryKline(symbol);
    if (!entryKline) continue;

    const idx = entryKline.highs.length - 1;
    const lastOpenTime = entryKline.timeStamps[idx];

    if (openTime === lastOpenTime) {
      entryKline.highs[idx] = high;
      entryKline.lows[idx] = low;
      entryKline.opens[idx] = open;
      entryKline.closes[idx] = close;
      entryKline.volumes[idx] = volume;
      entryKline.timeStamps[idx] = openTime;
    } else if (openTime > lastOpenTime) {
      entryKline.highs.shift();
      entryKline.highs.push(high);
      entryKline.lows.shift();
      entryKline.lows.push(low);
      entryKline.opens.shift();
      entryKline.opens.push(open);
      entryKline.closes.shift();
      entryKline.closes.push(close);
      entryKline.volumes.shift();
      entryKline.volumes.push(volume);
      entryKline.timeStamps.shift();
      entryKline.timeStamps.push(openTime);
    }
  }

  //1780023240000

  // 2) 포지션/진입/청산 처리
  for (const { parsed } of latestBySymbol.values()) {
    const { k } = parsed.data;
    const isClosed = k.x;
    const symbol = k.s;
    const close = +k.c;
    const openTime = +k.t;
    const closeTime = +k.T;
    const entryKline = getEntryKline(symbol);

    if (!entryKline) continue;

    const hasPos = hasPosition(symbol);
    const { ENTRY_KLINE_INTERVAL = "1m" } = getSetup();

    if (!hasPos) {
      const offsetMs = getEntrySignalOffsetMs();
      const now = Date.now();
      const targetTime = closeTime + offsetMs;
      const canEvaluatePreClose =
        offsetMs < 0 && !isClosed && now >= targetTime && now < closeTime;
      const canEvaluateOnClose = offsetMs === 0 && isClosed;
      const canScheduleAfterClose = offsetMs > 0 && isClosed;
      const canSchedulePreClose = offsetMs < 0 && !isClosed && now < closeTime;

      if (canScheduleAfterClose) {
        scheduleEntrySignalAt({
          symbol,
          close,
          openTime,
          delayMs: targetTime - now,
          reason: "after-close",
        });
        continue;
      }

      if (!canEvaluatePreClose && canSchedulePreClose) {
        scheduleEntrySignalAt({
          symbol,
          close,
          openTime,
          delayMs: targetTime - now,
          reason: "pre-close",
        });
        continue;
      }

      if (!canEvaluatePreClose && !canEvaluateOnClose) {
        debugLog(
          `${symbol} → ${ENTRY_KLINE_INTERVAL} 진입 판단 대기 (offset=${offsetMs / 1000}s)`,
        );
        continue;
      }

      await evaluateEntrySignal({
        symbol,
        close,
        openTime,
        reason: canEvaluatePreClose ? "pre-close" : "closed",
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
let isQueueRunning = false;
function startQueueProcessor() {
  if (isQueueRunning) return;
  const { ENTRY_KLINE_INTERVAL } = getSetup();
  isQueueRunning = true;
  async function loop() {
    try {
      await processQueueBatch();
    } catch (err) {
      console.error(`${ENTRY_KLINE_INTERVAL} QueueProcessor 에러:`, err);
    }
    setTimeout(loop, 300);
  }
  loop();
}

// ------------------ 8) WS 시작 ------------------
export async function startEntryKlineWebsocket() {
  let symbols = getTargetSymbols();
  symbols = symbols.length ? symbols : await getUSDTFuturesSymbols();
  const { ENTRY_KLINE_INTERVAL } = getSetup();
  console.log(`\n🚀 ${ENTRY_KLINE_INTERVAL} Kline WebSocket 초기화 시작`);
  console.log(`📊 총 심볼 수: ${symbols.length}개`);

  for (let i = 0; i < symbols.length; i++) {
    const s = symbols[i];
    if (!getEntryKline(s)) {
      await new Promise((res) => setTimeout(res, 100));
      await loadEntryKline([s]);
    }

    if ((i + 1) % Math.ceil(symbols.length / 10) === 0) {
      console.log(
        `📊 ${ENTRY_KLINE_INTERVAL} Kline 로딩 진행률: ${Math.round(((i + 1) / symbols.length) * 100)}%`,
      );
    }
  }

  console.log(`✅ ${ENTRY_KLINE_INTERVAL} 초기 Kline 로딩 완료`);

  if (wsConnections.length === 0) {
    createMultipleStreams(symbols);
    startQueueProcessor();
  } else {
    console.log("⚠️ 기존 연결 종료 후 재시작");
    closeAllConnections();
    clearSymbolMutex();
    createMultipleStreams(symbols);
  }
}

export async function restartEntryKlineWebsocket() {
  const ENTRY_KLINE_INTERVAL = getEntryKlineInterval();
  console.log(`🔄 ${ENTRY_KLINE_INTERVAL} Kline WebSocket 재시작`);

  closeAllConnections();
  clearSymbolMutex();
  deleteAllEntryKline();

  await startEntryKlineWebsocket();
}

// ------------------ 9) 정리 함수 ------------------
export function closeEntryKlineWebsocket() {
  const { ENTRY_KLINE_INTERVAL } = getSetup();
  console.log(`🔌 ${ENTRY_KLINE_INTERVAL} Kline WebSocket 모든 연결 종료`);
  closeAllConnections();
}

// ------------------ 특정 심볼 구독 ------------------
export function subscribeEntryKline(symbol) {
  const { ENTRY_KLINE_INTERVAL } = getSetup();
  const msg = JSON.stringify({
    method: "SUBSCRIBE",
    params: [`${symbol.toLowerCase()}@kline_${ENTRY_KLINE_INTERVAL}`],
    id: Date.now(),
  });
  const activeWs = wsConnections.find((ws) => ws && ws.readyState === 1);
  if (activeWs) activeWs.send(msg);
}

// ------------------ 특정 심볼 구독 취소 ------------------
export function unsubscribeEntryKline(symbol) {
  const { ENTRY_KLINE_INTERVAL } = getSetup();
  const msg = JSON.stringify({
    method: "UNSUBSCRIBE",
    params: [`${symbol.toLowerCase()}@kline_${ENTRY_KLINE_INTERVAL}`],
    id: Date.now(),
  });
  wsConnections.forEach((ws) => {
    if (ws && ws.readyState === 1) ws.send(msg);
  });
}

// ------------------ 구독된 심볼 체크 ------------------
export function checkEntryKlineSubscriptions() {
  const msg = JSON.stringify({ method: "LIST_SUBSCRIPTIONS", id: Date.now() });
  wsConnections.forEach((ws) => {
    if (ws && ws.readyState === 1) ws.send(msg);
  });
}
