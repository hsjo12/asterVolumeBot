import { getSetup } from "../main/setupManager.js";
import { checkExit } from "../positionProcessor/checkExit.js";
import { getPosition, hasPosition } from "../storage/userState.js";
import { sendMail, sendMail2 } from "../utils/mail.js";
import { reconcile24hChangeSymbols } from "../utils/changeSymbolsUpdater.js";
import {
  calculatePnlAndPercentage,
  colorPnlLog,
  formatKstTime,
  getKstTimeText,
} from "../utils/utils.js";
import { closePosition } from "../utils/positionUtils.js";

const formatLogInfo = (info) => {
  if (typeof info === "string") return info;
  try {
    return JSON.stringify(info);
  } catch {
    return String(info);
  }
};

const reconcileAfterClose = async (symbol, res) => {
  if (res) await reconcile24hChangeSymbols();
  return res;
};

export const closeTrade = async (params) => {
  try {
    const { symbol, latestPrice } = params;

    if (symbol == null || latestPrice == null) return;
    if (!hasPosition(symbol)) return;

    const setup = getSetup();
    const { positionAmt, entryPrice, positionSide, initialMargin, filledTime } =
      getPosition(symbol);

    const { pnl, pnlPercent } = calculatePnlAndPercentage(
      positionAmt,
      entryPrice,
      latestPrice,
      positionSide,
      initialMargin,
    );
    const formattedPnl = pnl.toFixed(2);
    const formattedPnlPercent = pnlPercent.toFixed(2);
    const secondsFromFill = filledTime
      ? (Date.now() - filledTime) / 1000
      : null;

    if (
      !(setup.USE_ALGO_STOP_LOSS ?? false) &&
      pnlPercent <= setup.STOP_LOSS_PERCENT
    ) {
      console.log(
        colorPnlLog(
          `[${getKstTimeText()} KST] ${symbol} 스탑 로스 청산: 진입가 ${entryPrice}, 청산가 ${latestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
          pnl,
        ),
      );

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
          `[${formatKstTime(now)} KST] ${symbol} ${positionSide} 즉시(INSTANT) 청산\n체결시간 ${formatKstTime(filledTime)} KST, 현재시간 ${formatKstTime(now)} KST, 소요 ${secondsFromFill.toFixed(2)}초\n진입가 ${entryPrice}, 청산가 ${latestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
          pnl,
        ),
      );

      return await reconcileAfterClose(
        symbol,
        await closePosition(symbol, positionAmt, positionSide),
      );
    }

    if ([2, 3].includes(setup.STRATEGY_MODE)) {
      const exitSignal = checkExit(symbol, positionSide);
      if (exitSignal.pass && pnlPercent >= setup.MINIMUM_PNL_PERCENT) {
        const res = await closePosition(symbol, positionAmt, positionSide);
        if (!res) return;

        await reconcileAfterClose(symbol, res);

        console.log(
          colorPnlLog(
            `[${getKstTimeText()} KST] ${symbol} ${positionSide} Strategy${setup.STRATEGY_MODE} 청산: 진입가 ${entryPrice}, 청산가 ${latestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
            pnl,
          ),
        );
        console.log(
          `[${getKstTimeText()} KST] ${symbol} 청산 사유: ${formatLogInfo(exitSignal.info)}`,
        );
        if (setup.SEND_MAIL) {
          await sendMail(symbol, entryPrice, exitSignal.info);
        }
        return;
      }
    }

    if (pnlPercent >= setup.MAXIMUM_PNL_PERCENT) {
      console.log(
        colorPnlLog(
          `[${getKstTimeText()} KST] ${symbol} ${positionSide} 최대 수익률 청산: 진입가 ${entryPrice}, 청산가 ${latestPrice}, 손익 ${formattedPnl}USDT, 손익률 ${formattedPnlPercent}%`,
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
    }
  } catch (error) {
    console.error("Trade close error:", error);
  }
};
