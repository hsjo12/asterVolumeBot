import { getSetup } from "../main/setupManager.js";
import { getPosition, hasPosition } from "../storage/userState.js";
import { sendMail2 } from "../utils/mail.js";
import { reconcile24hChangeSymbols } from "../utils/changeSymbolsUpdater.js";
import {
  calculatePnlAndPercentage,
  colorPnlLog,
  formatKstTime,
  getKstTimeText,
} from "../utils/utils.js";
import {
  closePartialPositionByDepth,
  closePosition,
} from "../utils/positionUtils.js";
import { getDepthClosePlanByPnl } from "../storage/marketData.js";

const reconcileAfterClose = async (symbol, res) => {
  if (res) await reconcile24hChangeSymbols();
  return res;
};

const formatPriceLog = (price) => Number(price).toFixed(4);

export const closeTrade = async (params) => {
  try {
    const { symbol, latestPrice } = params;

    if (symbol == null || latestPrice == null) return;
    if (!hasPosition(symbol)) return;

    const setup = getSetup();
    const { positionAmt, entryPrice, positionSide, initialMargin, filledTime } =
      getPosition(symbol);

    const { pnl, pnlPercent } = calculatePnlAndPercentage(
      symbol,
      positionAmt,
      entryPrice,
      latestPrice,
      positionSide,
      initialMargin,
    );
    const formattedPnl = pnl.toFixed(2);
    const formattedPnlPercent = pnlPercent.toFixed(2);
    const formattedEntryPrice = formatPriceLog(entryPrice);
    const formattedLatestPrice = formatPriceLog(latestPrice);
    const secondsFromFill = filledTime
      ? (Date.now() - filledTime) / 1000
      : null;

    if (
      !(setup.USE_ALGO_STOP_LOSS ?? false) &&
      pnlPercent <= setup.STOP_LOSS_PERCENT
    ) {
      console.log(
        colorPnlLog(
          `[${getKstTimeText()} KST] ${symbol} 스탑 로스 청산: 진입가 ${formattedEntryPrice}, 청산가 ${formattedLatestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
          pnl,
        ),
      );

      return await reconcileAfterClose(
        symbol,
        await closePosition(symbol, positionAmt, positionSide),
      );
    }

    // DEPTH 기반
    if (setup.USE_DEPTH_CLOSE) {
      const instantWindow =
        setup.INSTANT_CLOSE_PROFIT !== false &&
        secondsFromFill != null &&
        secondsFromFill >= setup.INSTANT_CLOSE_SECOND_FROM &&
        secondsFromFill <= setup.INSTANT_CLOSE_SECOND_TO;
      const threshold = instantWindow
        ? setup.INSTANT_CLOSE_PROFIT
        : setup.MAXIMUM_PNL_PERCENT;
      const closeReason = instantWindow ? "즉시(INSTANT)" : "최대 수익률";

      const depthClosePlan = getDepthClosePlanByPnl({
        symbol,
        positionSide,
        positionAmt,
        entryPrice,
        initialMargin,
        threshold,
        calculatePnlAndPercentage,
      });

      if (!depthClosePlan) return;

      console.log(
        colorPnlLog(
          `[${getKstTimeText()} KST] ${symbol} ${positionSide} depth 기반 ${closeReason} ${depthClosePlan.isFullClose ? "전체" : "부분"} 청산: 진입가 ${formattedEntryPrice}, 예상평균청산가 ${formatPriceLog(depthClosePlan.averagePrice)}, 수량 ${Math.abs(depthClosePlan.positionAmt)}, 손익 ${depthClosePlan.pnl.pnl.toFixed(2)}USDT, 손익률 ${depthClosePlan.pnl.pnlPercent.toFixed(2)}%`,
          depthClosePlan.pnl.pnl,
        ),
      );

      if (!depthClosePlan.isFullClose) {
        return await closePartialPositionByDepth(
          symbol,
          depthClosePlan.positionAmt,
          positionSide,
        );
      }

      if (!instantWindow && setup.SEND_MAIL) {
        sendMail2(
          symbol,
          entryPrice,
          depthClosePlan.averagePrice,
          positionSide,
          "MAX PNL CLOSED",
        );
      }

      return await reconcileAfterClose(
        symbol,
        await closePosition(symbol, positionAmt, positionSide),
      );
    }

    if (
      setup.INSTANT_CLOSE_PROFIT !== false &&
      secondsFromFill != null &&
      secondsFromFill >= setup.INSTANT_CLOSE_SECOND_FROM &&
      secondsFromFill <= setup.INSTANT_CLOSE_SECOND_TO &&
      pnlPercent >= setup.INSTANT_CLOSE_PROFIT
    ) {
      const now = Date.now();
      console.log(
        colorPnlLog(
          `[${formatKstTime(now)} KST] ${symbol} ${positionSide} 즉시(INSTANT) 청산\n체결시간 ${formatKstTime(filledTime)} KST, 현재시간 ${formatKstTime(now)} KST, 소요 ${secondsFromFill.toFixed(2)}초\n진입가 ${formattedEntryPrice}, 청산가 ${formattedLatestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
          pnl,
        ),
      );

      return await reconcileAfterClose(
        symbol,
        await closePosition(symbol, positionAmt, positionSide),
      );
    }

    if (pnlPercent < setup.MAXIMUM_PNL_PERCENT) return;

    console.log(
      colorPnlLog(
        `[${getKstTimeText()} KST] ${symbol} ${positionSide} 최대 수익률 청산: 진입가 ${formattedEntryPrice}, 청산가 ${formattedLatestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
        pnl,
      ),
    );

    if (setup.SEND_MAIL) {
      sendMail2(
        symbol,
        entryPrice,
        latestPrice,
        positionSide,
        "MAX PNL CLOSED",
      );
    }

    return await reconcileAfterClose(
      symbol,
      await closePosition(symbol, positionAmt, positionSide),
    );
  } catch (error) {
    console.error("Trade close error:", error);
  }
};
