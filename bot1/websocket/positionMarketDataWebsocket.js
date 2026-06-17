import { WebSocket } from "ws";

import {
  clearAllMarketData,
  clearMarketData,
  setDepth,
} from "../storage/marketData.js";

const DEPTH_LEVELS = 20;
const DEPTH_INTERVAL = "100ms";
const RECONNECT_DELAY_MS = 3000;

let ws = null;
let subscribedSymbols = new Set();
let reconnectTimer = null;
let shouldReconnect = false;

const normalizeSymbols = (symbols) =>
  [...new Set((symbols || []).map((s) => String(s).toUpperCase()))].sort();

const getStreamSymbol = (stream) =>
  String(stream || "")
    .split("@")[0]
    .toUpperCase();

function closeConnection() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (!ws) return;

  const current = ws;
  ws = null;

  try {
    current.removeAllListeners();
    if (
      current.readyState === WebSocket.OPEN ||
      current.readyState === WebSocket.CONNECTING
    ) {
      current.close();
    }
  } catch {}
}

function handleMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch {
    return;
  }

  if (msg.id !== undefined && msg.result === null) return;

  const stream = msg.stream;
  const data = msg.data || msg;
  const symbol = data.s || getStreamSymbol(stream);
  if (!symbol) return;

  if (stream?.includes("@depth")) {
    setDepth(symbol, {
      bids: data.bids || data.b || [],
      asks: data.asks || data.a || [],
    });
  }
}

function connect(symbols) {
  closeConnection();

  if (!symbols.length) {
    clearAllMarketData();
    subscribedSymbols = new Set();
    return;
  }

  const streams = symbols
    .map((symbol) => `${symbol.toLowerCase()}@depth${DEPTH_LEVELS}@${DEPTH_INTERVAL}`)
    .join("/");

  shouldReconnect = true;
  subscribedSymbols = new Set(symbols);
  ws = new WebSocket(`wss://fstream.asterdex.com/stream?streams=${streams}`);

  ws.on("open", () => {
    console.log(
      `position market-data WS connected: ${symbols.join(", ")}`,
    );
  });

  ws.on("message", handleMessage);

  ws.on("close", (code, reason) => {
    console.warn(
      `position market-data WS closed: code=${code}, reason=${reason?.toString() || "none"}`,
    );
    if (!shouldReconnect || reconnectTimer) return;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect([...subscribedSymbols]);
    }, RECONNECT_DELAY_MS);
  });

  ws.on("error", (error) => {
    console.error("position market-data WS error:", error.message);
    try {
      ws?.close();
    } catch {}
  });
}

export function syncPositionMarketDataSubscriptions(symbols) {
  const nextSymbols = normalizeSymbols(symbols);
  const currentSymbols = [...subscribedSymbols].sort();

  if (nextSymbols.join(",") === currentSymbols.join(",")) return;

  const nextSet = new Set(nextSymbols);
  for (const symbol of currentSymbols) {
    if (!nextSet.has(symbol)) clearMarketData(symbol);
  }

  shouldReconnect = false;
  connect(nextSymbols);
}

export function closePositionMarketDataWebsocket() {
  shouldReconnect = false;
  subscribedSymbols = new Set();
  closeConnection();
  clearAllMarketData();
}
