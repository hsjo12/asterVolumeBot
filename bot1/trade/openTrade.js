import { getSetup } from "../main/setupManager.js";

import {
  getFutureUSDTBalance,
  hasOpenOrder,
  hasPosition,
} from "../storage/userState.js";

import { sendMail } from "../utils/mail.js";
import { getKstTimeText } from "../utils/utils.js";

import { getEntryPrice, shouldUseMarketEntry } from "./entryPrice.js";
import { openMarketPosition, openPosition } from "../utils/positionUtils.js";

let balanceFlag = true;

const formatLogInfo = (info) => {
  if (typeof info === "string") return info;
  try {
    return JSON.stringify(info);
  } catch {
    return String(info);
  }
};

const checkUserBalance = () => {
  const userBalance = getFutureUSDTBalance();
  const { MIN_TRADE_AMOUNT } = getSetup();
  if (userBalance < MIN_TRADE_AMOUNT) {
    if (!balanceFlag) {
      console.log(
        `\n💥 USDT 잔액(${userBalance} USDT)이 최소 거래금액(${MIN_TRADE_AMOUNT} USDT)보다 적어 시그널 확인 및 트레이드 스킵.`,
      );
      balanceFlag = true;
    }
    return false;
  }

  balanceFlag = false;
  return true;
};

export const openTrade = async (params) => {
  try {
    const { symbol, latestPrice, volumeTrend, info } = params;

    if (symbol == null || latestPrice == null || volumeTrend == null) {
      return null;
    }

    if (hasPosition(symbol) || hasOpenOrder(symbol)) {
      return null;
    }

    if (!checkUserBalance()) return null;

    if (hasPosition(symbol) || hasOpenOrder(symbol)) {
      console.log(`Duplicate order guard before entry: ${symbol}`);
      return null;
    }

    const { SEND_MAIL } = getSetup();
    const useMarketOrder = shouldUseMarketEntry();
    const entryPrice = useMarketOrder
      ? latestPrice
      : getEntryPrice({ symbol, latestPrice, volumeTrend });
    if (!entryPrice) return null;

    const res = useMarketOrder
      ? await openMarketPosition(symbol, volumeTrend, entryPrice)
      : await openPosition(symbol, volumeTrend, entryPrice);

    if (res) {
      console.log(
        `[${getKstTimeText()} KST] ${symbol} ${useMarketOrder ? "market" : "limit"} entry info: ${formatLogInfo(info)}`,
      );
      if (SEND_MAIL) await sendMail(symbol, latestPrice, info);
    }

    return res ?? null;
  } catch (error) {
    console.error(`Trade error:`, error);
    return null;
  }
};
