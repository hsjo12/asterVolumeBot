import { MACD } from "technicalindicators";

const emptyFlags = {
  isGoldenCrossNew: false,
  isGoldenCrossOngoing: false,
  isGoldenCrossStrengthening: false,
  isGoldenCrossWeakening: false,
  isDeadCrossNew: false,
  isDeadCrossOngoing: false,
  isDeadCrossStrengthening: false,
  isDeadCrossWeakening: false,
};

export function calculateMACD(
  values,
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
) {
  const macdInput = {
    values,
    fastPeriod,
    slowPeriod,
    signalPeriod,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  };

  return MACD.calculate(macdInput).map((item) => ({
    macdValue: item.MACD,
    signalValue: item.signal,
    histogramValue: item.histogram,
  }));
}

export function detectCross(arr) {
  const empty = {
    ...emptyFlags,
    diffNow: null,
    diffPrev: null,
    histDelta: null,
  };

  if (!Array.isArray(arr) || arr.length < 2) return empty;

  const eps = 1e-12;
  const curr = arr.at(-1);
  const prev = arr.at(-2);

  const diffNow = curr.macdValue - curr.signalValue;
  const diffPrev = prev.macdValue - prev.signalValue;

  const isGoldenCrossNew = diffPrev <= eps && diffNow > eps;
  const isDeadCrossNew = diffPrev >= -eps && diffNow < -eps;

  const isGoldenCrossOngoing = diffNow > eps;
  const isDeadCrossOngoing = diffNow < -eps;

  const histDelta = curr.histogramValue - prev.histogramValue;

  const isGoldenCrossStrengthening = isGoldenCrossOngoing && histDelta > eps;
  const isGoldenCrossWeakening = isGoldenCrossOngoing && histDelta < -eps;

  const isDeadCrossStrengthening = isDeadCrossOngoing && histDelta < -eps;
  const isDeadCrossWeakening = isDeadCrossOngoing && histDelta > eps;

  return {
    isGoldenCrossNew,
    isGoldenCrossOngoing,
    isGoldenCrossStrengthening,
    isGoldenCrossWeakening,
    isDeadCrossNew,
    isDeadCrossOngoing,
    isDeadCrossStrengthening,
    isDeadCrossWeakening,
    diffNow,
    diffPrev,
    histDelta,
  };
}

export function analyzeMACD(values) {
  try {
    const macdData = calculateMACD(values);

    if (!Array.isArray(macdData) || macdData.length < 5) {
      return {
        ...emptyFlags,
        hist: null,
        zeroLine: null,
        macd: null,
        signal: null,
        diff: null,
        newCoinInsufficientPrice: true,
      };
    }

    const crossState = detectCross(macdData);
    const last = macdData.at(-1);
    const prev = macdData.at(-2);

    const eps = 1e-12;
    const zeroLine = {
      value: last.macdValue,
      position:
        last.macdValue > eps ? "above" : last.macdValue < -eps ? "below" : "on",
      above: last.macdValue > eps,
      below: last.macdValue < -eps,
    };

    const lookback = Math.min(20, macdData.length);
    const recent = macdData.slice(-lookback);
    const histMean =
      recent.reduce((sum, d) => sum + Math.abs(d.histogramValue), 0) /
      (recent.length || 1);

    const histValue = last.histogramValue;
    const histDelta = histValue - prev.histogramValue;
    const diff = last.macdValue - last.signalValue;
    const macdDelta = last.macdValue - prev.macdValue;
    const signalDelta = last.signalValue - prev.signalValue;

    return {
      ...emptyFlags,
      ...crossState,
      macd: last.macdValue,
      signal: last.signalValue,
      macdDelta,
      signalDelta,
      macdTrendUp: macdDelta > eps,
      macdTrendDown: macdDelta < -eps,
      signalTrendUp: signalDelta > eps,
      signalTrendDown: signalDelta < -eps,
      diff,
      hist: {
        value: histValue,
        mean: histMean,
        ratio: histMean ? Math.abs(histValue) / histMean : null,
        delta: histDelta,
        nearZero: histMean ? Math.abs(histValue) <= histMean * 0.4 : null,
      },
      zeroLine,
      newCoinInsufficientPrice: false,
    };
  } catch (error) {
    console.error("analyzeMACD error:", error);
    return {
      ...emptyFlags,
      hist: null,
      zeroLine: null,
      macd: null,
      signal: null,
      diff: null,
      newCoinInsufficientPrice: false,
    };
  }
}

export const macdPowerUp = (macd, ratioMin = 0.8) => {
  const eps = 1e-12;
  const delta = macd?.hist?.delta ?? 0;
  const ratio = macd?.hist?.ratio ?? 0;
  return delta > eps && ratio >= ratioMin;
};

export const macdPowerDown = (macd, ratioMin = 0.8) => {
  const eps = 1e-12;
  const delta = macd?.hist?.delta ?? 0;
  const ratio = macd?.hist?.ratio ?? 0;
  return delta < -eps && ratio >= ratioMin;
};

export const isChopZone = (macd) => macd?.hist?.nearZero === true;
