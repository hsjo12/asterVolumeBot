import { getSetup } from "../main/setupManager.js";
import { getTargetSymbols, setTargetSymbols } from "../storage/symbols.js";
import {
  checkSubscriptions15m,
  subscribeC15m,
} from "../websocket/c15mKlineWebsocket.js";
import {
  checkSubscriptions1h,
  subscribeC1h,
} from "../websocket/c1hKlineWebsocket.js";
import {
  checkSubscriptions1m,
  subscribeC1m,
} from "../websocket/c1mKlineWebsocket.js";
import {
  checkSubscriptions4h,
  subscribeC4h,
} from "../websocket/c4hKlineWebsocket.js";
import {
  fetchTickAndMinNotionalValue,
  initLeverageAndMarginTypes,
  loadInitData,
} from "./fetchCoins.js";
import { processWsBatches } from "./utils.js";

export async function addNewSymbols(symbolsToAdd) {
  console.log(`Loading new symbols: ${symbolsToAdd.join(", ")}`);

  try {
    await fetchTickAndMinNotionalValue();
    await loadInitData(symbolsToAdd);

    const currentSymbols = getTargetSymbols();
    const updatedSymbols = [...currentSymbols, ...symbolsToAdd];
    setTargetSymbols(updatedSymbols);

    await initLeverageAndMarginTypes({ symbols: symbolsToAdd });

    await processWsBatches(
      symbolsToAdd,
      async (symbol) => {
        const { STRATEGY_MODE = 0, ENTRY_PRICE_MODE = 0 } = getSetup();
        subscribeC1m(symbol);
        if (
          [2, 3].includes(STRATEGY_MODE) ||
          [2, 3].includes(ENTRY_PRICE_MODE)
        ) {
          subscribeC15m(symbol);
        }
        if (STRATEGY_MODE === 3 || ENTRY_PRICE_MODE === 1) {
          subscribeC1h(symbol);
        }
        if (STRATEGY_MODE === 3) {
          subscribeC4h(symbol);
        }
      },
      "subscribe",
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

    console.log(`✅ 추가된 심볼: ${symbolsToAdd.join(", ")}`);
  } catch (error) {
    console.error("Error while adding symbols:", error.message);
  }
}
