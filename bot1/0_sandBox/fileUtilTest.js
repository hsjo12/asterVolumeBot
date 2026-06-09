import {
  getPartialTradeHistory,
  setPartialSellAmt,
} from "../storage/tradeHistory.js";
import { writeTradeHistoryBySymbol } from "../utils/fileUtils.js";

(async () => {
  const symbol = "BTCUSDT";
  await setPartialSellAmt(symbol, 0.5);
  const partialHistory = await getPartialTradeHistory(symbol);
  await writeTradeHistoryBySymbol(symbol, partialHistory);
})();
