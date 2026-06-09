import { getC15mKline, getC1hKline } from "../storage/klines.js";
import { getSetup } from "../main/setupManager.js";
import { strategy2Exit } from "../strategy/strategy2.js";
import { strategy3Exit } from "../strategy/strategy3.js";

const emptySignal = { pass: false, volumeTrend: null, info: null };

export function checkExit(symbol, positionSide) {
  try {
    const { STRATEGY_MODE = 0 } = getSetup();
    const c15mk = getC15mKline(symbol) ?? {};

    if (STRATEGY_MODE === 2) {
      return strategy2Exit({
        positionSide,
        c15mCloses: c15mk.closes ?? [],
        c15mKlines: c15mk,
      });
    }

    if (STRATEGY_MODE === 3) {
      const c1hk = getC1hKline(symbol) ?? {};
      return strategy3Exit({
        positionSide,
        c15mKlines: c15mk,
        c1hKlines: c1hk,
      });
    }

    return emptySignal;
  } catch (err) {
    console.error(`checkExit Error (${symbol}):`, err);
    return emptySignal;
  }
}
