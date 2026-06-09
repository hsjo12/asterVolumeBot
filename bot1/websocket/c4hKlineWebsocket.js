import { getC4hKline } from "../storage/klines.js";
import { loadC4hKline } from "../utils/fetchCoins.js";
import { createKlineWebsocketManager } from "./klineWebsocketManager.js";

const manager = createKlineWebsocketManager({
  interval: "4h",
  label: "4h",
  strategyModes: [3],
  getKline: getC4hKline,
  loadKline: (symbols) => loadC4hKline(symbols),
});

export const startC4hKlineWebsocket = manager.start;
export const closeC4hKlineWebsocket = manager.close;
export const subscribeC4h = manager.subscribe;
export const unsubscribeC4h = manager.unsubscribe;
export const checkSubscriptions4h = manager.checkSubscriptions;
