import {
  getC15mKline,
  getC1hKline,
  getC1mKline,
  getC4hKline,
} from "../storage/klines.js";
import { getSetup } from "../main/setupManager.js";
import { strategy0 } from "../strategy/strategy0.js";
import { strategy1 } from "../strategy/strategy1.js";
import { strategy2 } from "../strategy/strategy2.js";
import { strategy3 } from "../strategy/strategy3.js";

const emptySignal = { pass: false, volumeTrend: null, info: null };
const strategies = {
  0: strategy0,
  1: strategy1,
  2: strategy2,
  3: strategy3,
};

export function checkEntry(symbol, currentPrice) {
  try {
    const c1mk = getC1mKline(symbol) ?? {};
    const c15mk = getC15mKline(symbol) ?? {};
    const c1hk = getC1hKline(symbol) ?? {};
    const c4hk = getC4hKline(symbol) ?? {};
    const closes = c1mk.closes ?? [];
    const volumes = c1mk.volumes ?? [];
    const { STRATEGY_MODE = 0 } = getSetup();
    const strategy = strategies[STRATEGY_MODE] ?? strategy0;

    return strategy({
      symbol,
      currentPrice,
      closes,
      volumes,
      c15mCloses: c15mk.closes ?? [],
      c15mKlines: c15mk,
      c1hCloses: c1hk.closes ?? [],
      c1hKlines: c1hk,
      c4hCloses: c4hk.closes ?? [],
      c4hKlines: c4hk,
      klines: c1mk,
    });
  } catch (err) {
    console.error(`❌ checkEntry Error (${symbol}):`, err);
    return emptySignal;
  }
}
