import { StochasticRSI } from "technicalindicators";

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

export function analyzeStochRSI(values) {
  try {
    const rsiPeriod = 14;
    const stochasticPeriod = 14;
    const kPeriod = 3;
    const dPeriod = 3;
    const trendPeriod = 5;
    const strengthPeriod = 3;

    const results = StochasticRSI.calculate({
      values,
      rsiPeriod,
      stochasticPeriod,
      kPeriod,
      dPeriod,
    });

    if (!Array.isArray(results) || results.length < trendPeriod + strengthPeriod + 2) {
      return {
        ...emptyFlags,
        valid: false,
        value: null,
        ma: null,
        prevValue: null,
        prevMa: null,
        diff: null,
        prevDiff: null,
      };
    }

    const eps = 1e-8;
    const latest = results.at(-1);
    const prev = results.at(-2);

    const value = latest?.k ?? 0;
    const ma = latest?.d ?? 0;
    const prevValue = prev?.k ?? 0;
    const prevMa = prev?.d ?? 0;

    const diff = value - ma;
    const prevDiff = prevValue - prevMa;

    const isGoldenCrossNew = prevDiff <= eps && diff > eps;
    const isDeadCrossNew = prevDiff >= -eps && diff < -eps;
    const isGoldenCrossOngoing = diff > eps;
    const isDeadCrossOngoing = diff < -eps;

    const diffs = results.map((v) => (v.k ?? 0) - (v.d ?? 0));
    const trendDiffs = diffs.slice(-trendPeriod);
    const avgDiff =
      trendDiffs.reduce((sum, current) => sum + current, 0) /
      (trendDiffs.length || 1);

    const recentDiffs = diffs.slice(-strengthPeriod);
    const prevDiffs = diffs.slice(-(strengthPeriod * 2), -strengthPeriod);
    const avgRecentDiff =
      recentDiffs.reduce((sum, current) => sum + current, 0) /
      (recentDiffs.length || 1);
    const avgPrevDiff =
      prevDiffs.reduce((sum, current) => sum + current, 0) /
      (prevDiffs.length || 1);
    const diffMomentum = avgRecentDiff - avgPrevDiff;

    const isKUp = value > prevValue + eps;
    const isKDown = value < prevValue - eps;
    const isDiffExpanding = diff > prevDiff + eps;
    const isDiffShrinking = diff < prevDiff - eps;

    const isGoldenCrossStrengthening =
      isGoldenCrossNew || (isGoldenCrossOngoing && isKUp && isDiffExpanding);
    const isGoldenCrossWeakening =
      isGoldenCrossOngoing && !isGoldenCrossNew && isKDown && isDiffShrinking;
    const isDeadCrossStrengthening =
      isDeadCrossNew || (isDeadCrossOngoing && isKDown && isDiffShrinking);
    const isDeadCrossWeakening =
      isDeadCrossOngoing && !isDeadCrossNew && isKUp && isDiffExpanding;

    return {
      ...emptyFlags,
      value,
      ma,
      prevValue,
      prevMa,
      diff,
      prevDiff,
      isGoldenCrossNew,
      isDeadCrossNew,
      isGoldenCrossOngoing,
      isDeadCrossOngoing,
      isGoldenCrossStrengthening,
      isGoldenCrossWeakening,
      isDeadCrossStrengthening,
      isDeadCrossWeakening,
      isKUp,
      isKDown,
      isDiffExpanding,
      isDiffShrinking,
      avgDiff,
      diffMomentum,
      avgRecentDiff,
      avgPrevDiff,
      valid: true,
    };
  } catch (error) {
    console.error("analyzeStochRSI error:", error);
    return {
      ...emptyFlags,
      valid: false,
      value: null,
      ma: null,
      prevValue: null,
      prevMa: null,
      diff: null,
      prevDiff: null,
    };
  }
}
