import { WebSocket } from "ws";

import { getSetup } from "../main/setupManager.js";
import { getTargetSymbols } from "../storage/symbols.js";
import { getUSDTFuturesSymbols } from "../utils/fetchCoins.js";
import { reconnectWithDelay } from "../utils/utils.js";

const STREAMS_PER_CONNECTION = 100;
const PING_BASE_OFFSET = 0;

const chunkArray = (array, size) => {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
};

export function createKlineWebsocketManager({
  interval,
  label,
  strategyModes,
  entryPriceModes = [],
  getKline,
  loadKline,
}) {
  const wsConnections = [];
  const messageQueue = [];
  const symbolLastUpdate = new Map();

  let isReconnecting = false;
  let isUpdatingKline = false;
  let isQueueRunning = false;

  const isEnabled = () => {
    const { STRATEGY_MODE = 0, ENTRY_PRICE_MODE = 0 } = getSetup();
    return (
      strategyModes.includes(STRATEGY_MODE) ||
      entryPriceModes.includes(ENTRY_PRICE_MODE)
    );
  };

  function handleMessage(raw) {
    try {
      const rawStr = raw.toString();

      if (!rawStr.includes('"k":{')) {
        const parsed = JSON.parse(rawStr);
        if (parsed.id !== undefined && Array.isArray(parsed.result)) {
          const actualSymbols = parsed.result.map((s) =>
            s.split("@")[0].toUpperCase(),
          );
          console.log(`${label} subscriptions: ${actualSymbols.join(", ")}`);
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
    } catch (error) {
      console.error(`${label} message parse error:`, error);
    }
  }

  function createSingleConnection(symbols, connectionIndex) {
    if (!symbols.length) return null;

    const streams = symbols
      .map((s) => `${s.toLowerCase()}@kline_${interval}`)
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
            console.warn(`${label} WS[${connectionIndex}] missed pong ${missedPongs}/2`);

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
      console.log(`${label} WS[${connectionIndex}] connected (${symbols.length})`);
    });

    ws.on("message", handleMessage);

    ws.on("close", (code, reason) => {
      console.warn(
        `${label} WS[${connectionIndex}] closed (code: ${code}, reason: ${reason?.toString() || "none"})`,
      );

      if (ws.pingInitTimeout) clearTimeout(ws.pingInitTimeout);
      if (ws.pingInterval) clearInterval(ws.pingInterval);

      if (!isReconnecting) {
        isReconnecting = true;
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

              if (!isUpdatingKline) {
                isUpdatingKline = true;
                (async () => {
                  try {
                    for (const symbol of symbolsToReconnect) {
                      await new Promise((res) => setTimeout(res, 500));
                      await loadKline([symbol]);
                    }
                  } catch (error) {
                    console.error(`${label} background kline update error:`, error.message);
                  } finally {
                    isUpdatingKline = false;
                  }
                })();
              }
            } catch (error) {
              console.error(`${label} WS[${connectionIndex}] reconnect failed:`, error);
            } finally {
              isReconnecting = false;
            }
          },
          5000 + connectionIndex * 1000,
        );
      }
    });

    ws.on("error", (error) => {
      console.error(`${label} WS[${connectionIndex}] error:`, error.message);
      ws.close();
    });

    return ws;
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

  function createMultipleStreams(symbols) {
    closeAllConnections();

    const symbolChunks = chunkArray(symbols, STREAMS_PER_CONNECTION);
    console.log(
      `${label} Kline WS start: ${symbols.length} symbols, ${symbolChunks.length} connections`,
    );

    symbolChunks.forEach((chunk, index) => {
      setTimeout(() => {
        const ws = createSingleConnection(chunk, index);
        if (ws) wsConnections.push(ws);
      }, index * 1000);
    });
  }

  async function processQueueBatch() {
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

    for (const { parsed } of latestBySymbol.values()) {
      const { k } = parsed.data;
      const symbol = k.s;
      const kline = getKline(symbol);
      if (!kline) continue;

      const openTime = +k.t;
      const idx = kline.highs.length - 1;
      const lastOpenTime = kline.timeStamps[idx];
      const candle = {
        high: +k.h,
        low: +k.l,
        open: +k.o,
        close: +k.c,
        volume: +k.v,
        openTime,
      };

      if (openTime === lastOpenTime) {
        kline.highs[idx] = candle.high;
        kline.lows[idx] = candle.low;
        kline.opens[idx] = candle.open;
        kline.closes[idx] = candle.close;
        kline.volumes[idx] = candle.volume;
        kline.timeStamps[idx] = candle.openTime;
      } else if (openTime > lastOpenTime) {
        kline.highs.shift();
        kline.highs.push(candle.high);
        kline.lows.shift();
        kline.lows.push(candle.low);
        kline.opens.shift();
        kline.opens.push(candle.open);
        kline.closes.shift();
        kline.closes.push(candle.close);
        kline.volumes.shift();
        kline.volumes.push(candle.volume);
        kline.timeStamps.shift();
        kline.timeStamps.push(candle.openTime);
      }
    }
  }

  function startQueueProcessor() {
    if (isQueueRunning) return;
    isQueueRunning = true;

    async function loop() {
      try {
        await processQueueBatch();
      } catch (error) {
        console.error(`${label} QueueProcessor error:`, error);
      }
      setTimeout(loop, 300);
    }

    loop();
  }

  async function start() {
    if (!isEnabled()) return;

    let symbols = getTargetSymbols();
    symbols = symbols.length ? symbols : await getUSDTFuturesSymbols();

    console.log(`${label} Kline WebSocket init: ${symbols.length} symbols`);

    for (const symbol of symbols) {
      if (!getKline(symbol)) {
        await new Promise((res) => setTimeout(res, 100));
        await loadKline([symbol]);
      }
    }

    if (wsConnections.length === 0) {
      createMultipleStreams(symbols);
      startQueueProcessor();
    } else {
      closeAllConnections();
      createMultipleStreams(symbols);
    }
  }

  function subscribe(symbol) {
    if (!isEnabled()) return;

    const msg = JSON.stringify({
      method: "SUBSCRIBE",
      params: [`${symbol.toLowerCase()}@kline_${interval}`],
      id: Date.now(),
    });
    const activeWs = wsConnections.find((ws) => ws && ws.readyState === 1);
    if (activeWs) activeWs.send(msg);
  }

  function unsubscribe(symbol) {
    const msg = JSON.stringify({
      method: "UNSUBSCRIBE",
      params: [`${symbol.toLowerCase()}@kline_${interval}`],
      id: Date.now(),
    });
    wsConnections.forEach((ws) => {
      if (ws && ws.readyState === 1) ws.send(msg);
    });
  }

  function checkSubscriptions() {
    const msg = JSON.stringify({ method: "LIST_SUBSCRIPTIONS", id: Date.now() });
    wsConnections.forEach((ws) => {
      if (ws && ws.readyState === 1) ws.send(msg);
    });
  }

  return {
    start,
    close: closeAllConnections,
    subscribe,
    unsubscribe,
    checkSubscriptions,
  };
}
