import { getTargetSymbols, setTargetSymbols } from "../storage/symbols.js";
import {
  checkEntryKlineSubscriptions,
  subscribeEntryKline,
} from "../websocket/entryKlineWebsocket.js";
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
        subscribeEntryKline(symbol);
      },
      "subscribe",
    );

    setTimeout(() => {
      checkEntryKlineSubscriptions();
    }, 1500);

    console.log(`✅ 추가된 심볼: ${symbolsToAdd.join(", ")}`);
  } catch (error) {
    console.error("Error while adding symbols:", error.message);
  }
}
