import { BollingerBands } from "technicalindicators";

/**
 * Bollinger Bands 분석
 * @param {number[]} closes - 종가 배열
 * @param {number} period - 기간 (기본 20)
 * @param {number} stdDev - 표준편차 배수 (기본 2)
 */
export const analyzeBB = (closes, period = 20, stdDev = 2) => {
  try {
    if (!Array.isArray(closes) || closes.length < period + 1) {
      return { insufficient: true };
    }

    const results = BollingerBands.calculate({
      period,
      values: closes,
      stdDev,
    });

    if (!results || results.length < 2) {
      return { insufficient: true };
    }

    const latest = results.at(-1);
    const prev = results.at(-2);

    const upper = latest.upper;
    const middle = latest.middle;
    const lower = latest.lower;

    const bandwidth = (upper - lower) / middle;

    // 가격이 밴드 내 어디에 있는지 (0=하단, 50=중간, 100=상단)
    const percentB =
      upper !== lower ? ((closes.at(-1) - lower) / (upper - lower)) * 100 : 50;

    const prevPercentB =
      prev.upper !== prev.lower
        ? ((closes.at(-2) - prev.lower) / (prev.upper - prev.lower)) * 100
        : 50;

    const percentBRising = percentB > prevPercentB;

    return {
      upper,
      middle,
      lower,
      bandwidth,
      percentB,
      prevPercentB,
      percentBRising,
      insufficient: false,
    };
  } catch (error) {
    console.error("analyzeBB error:", error);
    return { insufficient: true };
  }
};
