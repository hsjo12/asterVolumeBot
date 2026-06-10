import { getSetup } from "../main/setupManager.js";
import { getTargetSymbols, setTargetSymbols } from "../storage/symbols.js";
import {
  checkSubscriptions15m,
  unsubscribeC15m,
} from "../websocket/c15mKlineWebsocket.js";
import {
  checkSubscriptions1h,
  unsubscribeC1h,
} from "../websocket/c1hKlineWebsocket.js";
import {
  checkSubscriptions1m,
  unsubscribeC1m,
} from "../websocket/c1mKlineWebsocket.js";
import {
  checkSubscriptions4h,
  unsubscribeC4h,
} from "../websocket/c4hKlineWebsocket.js";
import { processWsBatches } from "./utils.js";

export async function removeSymbolsFromTrading(symbolsToRemove) {
  const currentSymbols = getTargetSymbols();
  const actualSymbolsToRemove = symbolsToRemove.filter((symbol) =>
    currentSymbols.includes(symbol),
  );

  if (actualSymbolsToRemove.length === 0) {
    console.log(`No active symbols to remove: ${symbolsToRemove.join(", ")}`);
    return;
  }

  const updatedSymbols = currentSymbols.filter(
    (symbol) => !actualSymbolsToRemove.includes(symbol),
  );
  setTargetSymbols(updatedSymbols);

  await processWsBatches(
    actualSymbolsToRemove,
    async (symbol) => {
      const { STRATEGY_MODE = 0, ENTRY_PRICE_MODE = 0 } = getSetup();
      unsubscribeC1m(symbol);
      if ([2, 3].includes(STRATEGY_MODE) || [2, 3].includes(ENTRY_PRICE_MODE)) {
        unsubscribeC15m(symbol);
      }
      if (STRATEGY_MODE === 3 || ENTRY_PRICE_MODE === 1) {
        unsubscribeC1h(symbol);
      }
      if (STRATEGY_MODE === 3) {
        unsubscribeC4h(symbol);
      }
    },
    "unsubscribe",
  );

  setTimeout(() => {
    const { STRATEGY_MODE = 0, ENTRY_PRICE_MODE = 0 } = getSetup();
    checkSubscriptions1m();
    if ([2, 3].includes(STRATEGY_MODE) || [2, 3].includes(ENTRY_PRICE_MODE)) {
      checkSubscriptions15m();
    }
    if (STRATEGY_MODE === 3 || ENTRY_PRICE_MODE === 1) {
      checkSubscriptions1h();
    }
    if (STRATEGY_MODE === 3) {
      checkSubscriptions4h();
    }
  }, 1500);

  console.log(`✅ 삭제된 심볼: ${actualSymbolsToRemove.join(", ")}`);
}
