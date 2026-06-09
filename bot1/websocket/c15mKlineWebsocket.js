import { WebSocket } from "ws";

import { getC15mKline } from "../storage/klines.js";
import { getTargetSymbols } from "../storage/symbols.js";
import { getSetup } from "../main/setupManager.js";
import { getUSDTFuturesSymbols, loadC15mKline } from "../utils/fetchCoins.js";
import { reconnectWithDelay } from "../utils/utils.js";

const wsConnections = [];
const messageQueue15m = [];
const symbolLastUpdate = new Map();

let isReconnecting15m = false;
let isUpdatingKline15m = false;
let isQueueRunning15m = false;

const STREAMS_PER_CONNECTION = 100;
const PING_BASE_OFFSET = 0;

function handleMessage15m(raw) {
  try {
    const rawStr = raw.toString();

    if (!rawStr.includes('"k":{')) {
      const parsed = JSON.parse(rawStr);
      if (parsed.id !== undefined && Array.isArray(parsed.result)) {
        const actualSymbols = parsed.result.map((s) =>
          s.split("@")[0].toUpperCase(),
        );
        console.log(`15m Kline WS subscriptions: ${actualSymbols.join(", ")}`);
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
    messageQueue15m.push(parsed);
  } catch (error) {
    console.error("15m message parse error:", error);
  }
}

function createSingleConnection(symbols, connectionIndex) {
  if (!symbols.length) return null;

  const streams = symbols.map((s) => `${s.toLowerCase()}@kline_15m`).join("/");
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

  ws.on("ping", () => {
    isAlive = true;
    missedPongs = 0;
  });

  ws.pingInitTimeout = setTimeout(
    () => {
      const pingInterval = setInterval(() => {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          clearInterval(pingInterval);
          return;
        }

        if (!isAlive) {
          missedPongs++;
          console.warn(`15m WS[${connectionIndex}] missed pong ${missedPongs}/2`);

          if (missedPongs >= 2) {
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
    console.log(`15m WS[${connectionIndex}] connected (${symbols.length})`);
  });

  ws.on("message", handleMessage15m);

  ws.on("close", (code, reason) => {
    console.warn(
      `15m WS[${connectionIndex}] closed (code: ${code}, reason: ${reason?.toString() || "none"})`,
    );

    if (ws.pingInitTimeout) clearTimeout(ws.pingInitTimeout);
    if (ws.pingInterval) clearInterval(ws.pingInterval);

    if (!isReconnecting15m) {
      reconnectWithDelay(
        () => {
          try {
            const allSymbols = getTargetSymbols();
            const symbolChunks = chunkArray(allSymbols, STREAMS_PER_CONNECTION);
            const symbolsToReconnect = symbolChunks[connectionIndex];

            if (!symbolsToReconnect) return;

            wsConnections[connectionIndex] = createSingleConnection(
              symbolsToReconnect,
              connectionIndex,
            );

            if (!isUpdatingKline15m) {
              isUpdatingKline15m = true;
              (async () => {
                try {
                  for (const symbol of symbolsToReconnect) {
                    await new Promise((res) => setTimeout(res, 500));
                    await loadC15mKline([symbol]);
                  }
                } catch (error) {
                  console.error("15m background kline update error:", error.message);
                } finally {
                  isUpdatingKline15m = false;
                }
              })();
            }
          } catch (error) {
            console.error(`15m WS[${connectionIndex}] reconnect failed:`, error);
          }
        },
        5000 + connectionIndex * 1000,
      );
    }
  });

  ws.on("error", (error) => {
    console.error(`15m WS[${connectionIndex}] error:`, error.message);
    ws.close();
  });

  return ws;
}

function createMultipleStreams(symbols) {
  closeAllConnections();

  const symbolChunks = chunkArray(symbols, STREAMS_PER_CONNECTION);

  console.log(
    `15m Kline WS start: ${symbols.length} symbols, ${symbolChunks.length} connections`,
  );

  symbolChunks.forEach((chunk, index) => {
    setTimeout(() => {
      const ws = createSingleConnection(chunk, index);
      if (ws) wsConnections.push(ws);
    }, index * 1000);
  });
}

function chunkArray(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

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
}

async function processQueueBatch15m() {
  if (!messageQueue15m.length) return;

  const batch = messageQueue15m.splice(0, messageQueue15m.length);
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

  for (const { parsed } of latestBySymbol.values()) {
    const { k } = parsed.data;
    const symbol = k.s;
    const c15mKline = getC15mKline(symbol);
    if (!c15mKline) continue;

    const openTime = +k.t;
    const idx = c15mKline.highs.length - 1;
    const lastOpenTime = c15mKline.timeStamps[idx];
    const candle = {
      high: +k.h,
      low: +k.l,
      open: +k.o,
      close: +k.c,
      volume: +k.v,
      openTime,
    };

    if (openTime === lastOpenTime) {
      c15mKline.highs[idx] = candle.high;
      c15mKline.lows[idx] = candle.low;
      c15mKline.opens[idx] = candle.open;
      c15mKline.closes[idx] = candle.close;
      c15mKline.volumes[idx] = candle.volume;
      c15mKline.timeStamps[idx] = candle.openTime;
    } else if (openTime > lastOpenTime) {
      c15mKline.highs.shift();
      c15mKline.highs.push(candle.high);
      c15mKline.lows.shift();
      c15mKline.lows.push(candle.low);
      c15mKline.opens.shift();
      c15mKline.opens.push(candle.open);
      c15mKline.closes.shift();
      c15mKline.closes.push(candle.close);
      c15mKline.volumes.shift();
      c15mKline.volumes.push(candle.volume);
      c15mKline.timeStamps.shift();
      c15mKline.timeStamps.push(candle.openTime);
    }
  }
}

function startQueueProcessor15m() {
  if (isQueueRunning15m) return;
  isQueueRunning15m = true;

  async function loop() {
    try {
      await processQueueBatch15m();
    } catch (error) {
      console.error("15m QueueProcessor error:", error);
    }
    setTimeout(loop, 300);
  }

  loop();
}

export async function startC15mKlineWebsocket() {
  const { STRATEGY_MODE = 0, ENTRY_PRICE_MODE = 0 } = getSetup();
  if (
    ![2, 3].includes(STRATEGY_MODE) &&
    ![2, 3].includes(ENTRY_PRICE_MODE)
  ) {
    return;
  }

  let symbols = getTargetSymbols();
  symbols = symbols.length ? symbols : await getUSDTFuturesSymbols();

  console.log(`15m Kline WebSocket init: ${symbols.length} symbols`);

  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i];
    if (!getC15mKline(symbol)) {
      await new Promise((res) => setTimeout(res, 100));
      await loadC15mKline([symbol]);
    }
  }

  if (wsConnections.length === 0) {
    createMultipleStreams(symbols);
    startQueueProcessor15m();
  } else {
    closeAllConnections();
    createMultipleStreams(symbols);
  }
}

export function closeC15mKlineWebsocket() {
  closeAllConnections();
}

export function subscribeC15m(symbol) {
  const { STRATEGY_MODE = 0, ENTRY_PRICE_MODE = 0 } = getSetup();
  if (
    ![2, 3].includes(STRATEGY_MODE) &&
    ![2, 3].includes(ENTRY_PRICE_MODE)
  ) {
    return;
  }

  const msg = JSON.stringify({
    method: "SUBSCRIBE",
    params: [`${symbol.toLowerCase()}@kline_15m`],
    id: Date.now(),
  });
  const activeWs = wsConnections.find((ws) => ws && ws.readyState === 1);
  if (activeWs) activeWs.send(msg);
}

export function unsubscribeC15m(symbol) {
  const msg = JSON.stringify({
    method: "UNSUBSCRIBE",
    params: [`${symbol.toLowerCase()}@kline_15m`],
    id: Date.now(),
  });
  wsConnections.forEach((ws) => {
    if (ws && ws.readyState === 1) ws.send(msg);
  });
}

export function checkSubscriptions15m() {
  const msg = JSON.stringify({ method: "LIST_SUBSCRIPTIONS", id: Date.now() });
  wsConnections.forEach((ws) => {
    if (ws && ws.readyState === 1) ws.send(msg);
  });
}
