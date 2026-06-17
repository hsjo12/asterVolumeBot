import { getTargetSymbols, setTargetSymbols } from "../storage/symbols.js";
import {
  checkEntryKlineSubscriptions,
  unsubscribeEntryKline,
} from "../websocket/entryKlineWebsocket.js";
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
      unsubscribeEntryKline(symbol);
    },
    "unsubscribe",
  );

  setTimeout(() => {
    checkEntryKlineSubscriptions();
  }, 1500);

  console.log(`✅ 삭제된 심볼: ${actualSymbolsToRemove.join(", ")}`);
}
