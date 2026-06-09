import { analyzeBB } from "./indicators/bb.js";
import { analyzeMACD } from "./indicators/macd.js";
import { analyzeStochRSI } from "./indicators/stochRsi.js";

const emptySignal = {
  pass: false,
  volumeTrend: null,
  info: null,
};

const formatNumber = (value, digits = 4) => {
  return Number.isFinite(value) ? value.toFixed(digits) : "-";
};

const isGoldenHealthy = (indicator) => {
  return (
    indicator.isGoldenCrossNew ||
    (indicator.isGoldenCrossOngoing && !indicator.isGoldenCrossWeakening)
  );
};

const isDeadHealthy = (indicator) => {
  return (
    indicator.isDeadCrossNew ||
    (indicator.isDeadCrossOngoing && !indicator.isDeadCrossWeakening)
  );
};

const isRecoveringFromDead = (indicator) => {
  return indicator.isDeadCrossOngoing && indicator.isDeadCrossWeakening;
};

const isFallingFromGolden = (indicator) => {
  return indicator.isGoldenCrossOngoing && indicator.isGoldenCrossWeakening;
};

const countHigherLows = (lows) => {
  const last5 = Array.isArray(lows) ? lows.slice(-5) : [];
  let count = 0;

  for (let i = 1; i < last5.length; i++) {
    if (last5[i] > last5[i - 1]) count++;
  }

  return {
    count,
    outOf: 4,
    pass: last5.length >= 5 && count >= 3,
  };
};

const countLowerHighs = (highs) => {
  const last5 = Array.isArray(highs) ? highs.slice(-5) : [];
  let count = 0;

  for (let i = 1; i < last5.length; i++) {
    if (last5[i] < last5[i - 1]) count++;
  }

  return {
    count,
    outOf: 4,
    pass: last5.length >= 5 && count >= 3,
  };
};

const buildInfo = ({ strategy, symbol, reason, conditions, indicators }) => {
  return {
    strategy,
    symbol,
    reason,
    conditions,
    indicators,
  };
};

export const strategyLong3 = (ctx) => {
  const {
    symbol,
    c4hMacd,
    c1hMacd,
    c15mMacd,
    c4hStoch,
    c1hStoch,
    c15mStoch,
    c4hBB,
    c1hBB,
    c15mBB,
    c1hLows,
  } = ctx;

  try {
    const c4hOverboughtBlocked =
      !c4hBB?.insufficient && (c4hBB.percentB ?? 0) > 90;
    if (c4hOverboughtBlocked) return emptySignal;

    const c4hHardBear =
      c4hMacd.zeroLine?.below &&
      c4hMacd.macdTrendDown &&
      c4hMacd.signalTrendDown &&
      c4hMacd.isDeadCrossOngoing &&
      !c4hMacd.isDeadCrossWeakening;
    if (c4hHardBear) return emptySignal;

    const c4hStochOk =
      c4hStoch.isDeadCrossWeakening ||
      (c4hStoch.isGoldenCrossNew && (c4hStoch.diff ?? 0) >= 5) ||
      (c4hStoch.isGoldenCrossOngoing &&
        !c4hStoch.isGoldenCrossWeakening &&
        (c4hStoch.diff ?? 0) >= 5);

    if (!c4hStochOk) return emptySignal;

    const higherLows = countHigherLows(c1hLows);
    if (!higherLows.pass) return emptySignal;

    const c1hBBOk =
      !c1hBB?.insufficient &&
      (c1hBB.percentB ?? 0) >= 25 &&
      (c1hBB.percentB ?? 0) <= 72 &&
      c1hBB.percentBRising;

    const c15mBBAboveMid =
      !c15mBB?.insufficient &&
      (c15mBB.percentB ?? 0) >= 45 &&
      (c15mBB.percentB ?? 100) <= 95;

    const c1hUptrendMACDOk =
      isGoldenHealthy(c1hMacd) || isRecoveringFromDead(c1hMacd);

    const c1hUptrendStochOk = isGoldenHealthy(c1hStoch);

    const c15mUptrendMACDOk =
      c15mMacd.isGoldenCrossNew ||
      (c15mMacd.isGoldenCrossOngoing && (c15mMacd.hist?.value ?? 0) > 0) ||
      isRecoveringFromDead(c15mMacd);

    const c15mUptrendStochOk =
      isGoldenHealthy(c15mStoch) || isRecoveringFromDead(c15mStoch);

    const pass =
      c1hBBOk &&
      c15mBBAboveMid &&
      c1hUptrendMACDOk &&
      c1hUptrendStochOk &&
      c15mUptrendMACDOk &&
      c15mUptrendStochOk;

    if (!pass) return emptySignal;

    return {
      pass: true,
      volumeTrend: "LONG",
      info: buildInfo({
        strategy: "Long3 (UPTREND_BUILDING)",
        symbol,
        reason: "1H Higher Lows + BB mid recovery + 15m momentum confirmation",
        conditions: {
          "4h": {
            bb: { percentB: c4hBB?.percentB, overboughtBlocked: false },
            macd: {
              hardBear: c4hHardBear,
              zeroLine: c4hMacd.zeroLine?.position,
            },
            stoch: {
              pass: c4hStochOk,
              value: c4hStoch.value,
              diff: c4hStoch.diff,
              isDeadWeakening: c4hStoch.isDeadCrossWeakening,
              isGoldenOngoing: c4hStoch.isGoldenCrossOngoing,
            },
          },
          "1h": {
            higherLows,
            bb: {
              percentB: c1hBB?.percentB,
              rising: c1hBB?.percentBRising,
              pass: c1hBBOk,
            },
            macd: { pass: c1hUptrendMACDOk, hist: c1hMacd.hist?.value },
            stoch: { pass: c1hUptrendStochOk, value: c1hStoch.value },
          },
          "15m": {
            bb: { percentB: c15mBB?.percentB, pass: c15mBBAboveMid },
            macd: { pass: c15mUptrendMACDOk, hist: c15mMacd.hist?.value },
            stoch: { pass: c15mUptrendStochOk, value: c15mStoch.value },
          },
        },
        indicators: {
          c1hHigherLowCount: higherLows.count,
          c1hBBPercentB: c1hBB?.percentB,
          c15mBBPercentB: c15mBB?.percentB,
          c15mMacdHist: c15mMacd.hist?.value,
          c1hStoch: c1hStoch.value,
          c15mStoch: c15mStoch.value,
        },
      }),
    };
  } catch (error) {
    console.error(`StrategyLong3 error (${symbol}):`, error.message);
    return { ...emptySignal, info: { error: error.message, symbol } };
  }
};

export const strategyShort3 = (ctx) => {
  const {
    symbol,
    c4hMacd,
    c1hMacd,
    c15mMacd,
    c4hStoch,
    c1hStoch,
    c15mStoch,
    c4hBB,
    c1hBB,
    c15mBB,
    c1hHighs,
  } = ctx;

  try {
    const c4hOversoldBlocked =
      !c4hBB?.insufficient && (c4hBB.percentB ?? 100) < 10;
    if (c4hOversoldBlocked) return emptySignal;

    const c4hHardBull =
      c4hMacd.zeroLine?.above &&
      c4hMacd.macdTrendUp &&
      c4hMacd.signalTrendUp &&
      c4hMacd.isGoldenCrossOngoing &&
      !c4hMacd.isGoldenCrossWeakening;
    if (c4hHardBull) return emptySignal;

    const c4hStochOk =
      c4hStoch.isGoldenCrossWeakening ||
      (c4hStoch.isDeadCrossNew && (c4hStoch.diff ?? 0) <= -5) ||
      (c4hStoch.isDeadCrossOngoing &&
        !c4hStoch.isDeadCrossWeakening &&
        (c4hStoch.diff ?? 0) <= -5);

    if (!c4hStochOk) return emptySignal;

    const lowerHighs = countLowerHighs(c1hHighs);
    if (!lowerHighs.pass) return emptySignal;

    const c1hBBOk =
      !c1hBB?.insufficient &&
      (c1hBB.percentB ?? 100) >= 28 &&
      (c1hBB.percentB ?? 100) <= 75 &&
      !c1hBB.percentBRising;

    const c15mBBBelowMid =
      !c15mBB?.insufficient &&
      (c15mBB.percentB ?? 100) <= 55 &&
      (c15mBB.percentB ?? 0) >= 5;

    const c1hDowntrendMACDOk =
      isDeadHealthy(c1hMacd) || isFallingFromGolden(c1hMacd);

    const c1hDowntrendStochOk = isDeadHealthy(c1hStoch);

    const c15mDowntrendMACDOk =
      c15mMacd.isDeadCrossNew ||
      (c15mMacd.isDeadCrossOngoing && (c15mMacd.hist?.value ?? 0) < 0) ||
      isFallingFromGolden(c15mMacd);

    const c15mDowntrendStochOk =
      isDeadHealthy(c15mStoch) || isFallingFromGolden(c15mStoch);

    const pass =
      c1hBBOk &&
      c15mBBBelowMid &&
      c1hDowntrendMACDOk &&
      c1hDowntrendStochOk &&
      c15mDowntrendMACDOk &&
      c15mDowntrendStochOk;

    if (!pass) return emptySignal;

    return {
      pass: true,
      volumeTrend: "SHORT",
      info: buildInfo({
        strategy: "Short3 (DOWNTREND_BUILDING)",
        symbol,
        reason: "1H Lower Highs + BB mid rejection + 15m downside momentum",
        conditions: {
          "4h": {
            bb: { percentB: c4hBB?.percentB, oversoldBlocked: false },
            macd: {
              hardBull: c4hHardBull,
              zeroLine: c4hMacd.zeroLine?.position,
            },
            stoch: {
              pass: c4hStochOk,
              value: c4hStoch.value,
              diff: c4hStoch.diff,
              isGoldenWeakening: c4hStoch.isGoldenCrossWeakening,
              isDeadOngoing: c4hStoch.isDeadCrossOngoing,
            },
          },
          "1h": {
            lowerHighs,
            bb: {
              percentB: c1hBB?.percentB,
              rising: c1hBB?.percentBRising,
              pass: c1hBBOk,
            },
            macd: { pass: c1hDowntrendMACDOk, hist: c1hMacd.hist?.value },
            stoch: { pass: c1hDowntrendStochOk, value: c1hStoch.value },
          },
          "15m": {
            bb: { percentB: c15mBB?.percentB, pass: c15mBBBelowMid },
            macd: { pass: c15mDowntrendMACDOk, hist: c15mMacd.hist?.value },
            stoch: { pass: c15mDowntrendStochOk, value: c15mStoch.value },
          },
        },
        indicators: {
          c1hLowerHighCount: lowerHighs.count,
          c1hBBPercentB: c1hBB?.percentB,
          c15mBBPercentB: c15mBB?.percentB,
          c15mMacdHist: c15mMacd.hist?.value,
          c1hStoch: c1hStoch.value,
          c15mStoch: c15mStoch.value,
        },
      }),
    };
  } catch (error) {
    console.error(`StrategyShort3 error (${symbol}):`, error.message);
    return { ...emptySignal, info: { error: error.message, symbol } };
  }
};

export function strategy3({
  symbol,
  c15mKlines = {},
  c1hKlines = {},
  c4hKlines = {},
}) {
  const c15mCloses = c15mKlines.closes ?? [];
  const c1hCloses = c1hKlines.closes ?? [];
  const c4hCloses = c4hKlines.closes ?? [];

  if (
    c15mCloses.length < 35 ||
    c1hCloses.length < 35 ||
    c4hCloses.length < 35
  ) {
    return emptySignal;
  }

  const c15mMacd = analyzeMACD(c15mCloses);
  const c1hMacd = analyzeMACD(c1hCloses);
  const c4hMacd = analyzeMACD(c4hCloses);
  const c15mStoch = analyzeStochRSI(c15mCloses);
  const c1hStoch = analyzeStochRSI(c1hCloses);
  const c4hStoch = analyzeStochRSI(c4hCloses);

  if (
    c15mMacd.newCoinInsufficientPrice ||
    c1hMacd.newCoinInsufficientPrice ||
    c4hMacd.newCoinInsufficientPrice ||
    !c15mStoch.valid ||
    !c1hStoch.valid ||
    !c4hStoch.valid
  ) {
    return emptySignal;
  }

  const ctx = {
    symbol,
    c4hMacd,
    c1hMacd,
    c15mMacd,
    c4hStoch,
    c1hStoch,
    c15mStoch,
    c4hBB: analyzeBB(c4hCloses),
    c1hBB: analyzeBB(c1hCloses),
    c15mBB: analyzeBB(c15mCloses),
    c1hLows: c1hKlines.lows ?? [],
    c1hHighs: c1hKlines.highs ?? [],
  };

  const longSignal = strategyLong3(ctx);
  if (longSignal.pass) return longSignal;

  return strategyShort3(ctx);
}

export function strategy3Exit({
  c15mKlines = {},
  c1hKlines = {},
  positionSide,
}) {
  if (!["LONG", "SHORT"].includes(positionSide)) return emptySignal;

  const c15mCloses = c15mKlines.closes ?? [];
  const c1hCloses = c1hKlines.closes ?? [];
  if (c15mCloses.length < 35 || c1hCloses.length < 35) return emptySignal;

  const c15mMacd = analyzeMACD(c15mCloses);
  const c1hMacd = analyzeMACD(c1hCloses);
  const c15mStoch = analyzeStochRSI(c15mCloses);
  const c1hStoch = analyzeStochRSI(c1hCloses);

  if (
    c15mMacd.newCoinInsufficientPrice ||
    c1hMacd.newCoinInsufficientPrice ||
    !c15mStoch.valid ||
    !c1hStoch.valid
  ) {
    return emptySignal;
  }

  const longWeakening =
    positionSide === "LONG" &&
    (c15mMacd.isDeadCrossNew ||
      c15mMacd.macdTrendDown ||
      c15mMacd.signalTrendDown ||
      isFallingFromGolden(c15mMacd) ||
      (c15mStoch.isDeadCrossOngoing &&
        c15mStoch.isDeadCrossStrengthening &&
        (c15mStoch.diff ?? 0) <= -3) ||
      c1hStoch.isDeadCrossNew);

  const shortWeakening =
    positionSide === "SHORT" &&
    (c15mMacd.isGoldenCrossNew ||
      c15mMacd.macdTrendUp ||
      c15mMacd.signalTrendUp ||
      isRecoveringFromDead(c15mMacd) ||
      (c15mStoch.isGoldenCrossOngoing &&
        c15mStoch.isGoldenCrossStrengthening &&
        (c15mStoch.diff ?? 0) >= 3) ||
      c1hStoch.isGoldenCrossNew);

  if (!longWeakening && !shortWeakening) return emptySignal;

  return {
    pass: true,
    volumeTrend: positionSide === "LONG" ? "SHORT" : "LONG",
    info: [
      `Strategy3 EXIT: ${positionSide} momentum weakening`,
      `  - 15m MACD Hist ${formatNumber(c15mMacd.hist?.value)} Delta ${formatNumber(c15mMacd.hist?.delta)}`,
      `  - 15m Stoch K ${formatNumber(c15mStoch.value)} D ${formatNumber(c15mStoch.ma)} Diff ${formatNumber(c15mStoch.diff)}`,
      `  - 1h MACD Hist ${formatNumber(c1hMacd.hist?.value)} Delta ${formatNumber(c1hMacd.hist?.delta)}`,
      `  - 1h Stoch K ${formatNumber(c1hStoch.value)} D ${formatNumber(c1hStoch.ma)} Diff ${formatNumber(c1hStoch.diff)}`,
    ].join("\n"),
  };
}
