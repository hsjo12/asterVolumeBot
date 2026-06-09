import { getC1hKline } from "../storage/klines.js";
import { loadC1hKline } from "../utils/fetchCoins.js";
import { createKlineWebsocketManager } from "./klineWebsocketManager.js";

const manager = createKlineWebsocketManager({
  interval: "1h",
  label: "1h",
  strategyModes: [3],
  entryPriceModes: [1],
  getKline: getC1hKline,
  loadKline: (symbols) => loadC1hKline(symbols),
});

export const startC1hKlineWebsocket = manager.start;
export const closeC1hKlineWebsocket = manager.close;
export const subscribeC1h = manager.subscribe;
export const unsubscribeC1h = manager.unsubscribe;
export const checkSubscriptions1h = manager.checkSubscriptions;
