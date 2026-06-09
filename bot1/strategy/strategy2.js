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

const formatBool = (value) => (value ? "Y" : "N");

const formatVolumeInfo = (prevVolume, latestVolume) => {
  const diff = latestVolume - prevVolume;
  const percent =
    prevVolume === 0 ? "N/A" : `${((diff / prevVolume) * 100).toFixed(2)}%`;
  const sign = diff > 0 ? "+" : "";

  return `${prevVolume} -> ${latestVolume} (${sign}${diff.toFixed(2)}, ${percent})`;
};

const formatMacdInfo = (macd) => {
  return [
    `MACD ${formatNumber(macd.macd)}`,
    `Signal ${formatNumber(macd.signal)}`,
    `MacdDelta ${formatNumber(macd.macdDelta)}`,
    `SignalDelta ${formatNumber(macd.signalDelta)}`,
    `Diff ${formatNumber(macd.diff)}`,
    `Hist ${formatNumber(macd.hist?.value)}`,
    `HistDelta ${formatNumber(macd.hist?.delta)}`,
    `GoldenNew ${formatBool(macd.isGoldenCrossNew)}`,
    `GoldenOngoing ${formatBool(macd.isGoldenCrossOngoing)}`,
    `GoldenWeak ${formatBool(macd.isGoldenCrossWeakening)}`,
    `DeadNew ${formatBool(macd.isDeadCrossNew)}`,
    `DeadOngoing ${formatBool(macd.isDeadCrossOngoing)}`,
    `DeadWeak ${formatBool(macd.isDeadCrossWeakening)}`,
  ].join(", ");
};

const formatStochRsiInfo = (stoch) => {
  return [
    `K ${formatNumber(stoch.value)}`,
    `D ${formatNumber(stoch.ma)}`,
    `Diff ${formatNumber(stoch.diff)}`,
    `PrevDiff ${formatNumber(stoch.prevDiff)}`,
    `GoldenNew ${formatBool(stoch.isGoldenCrossNew)}`,
    `GoldenOngoing ${formatBool(stoch.isGoldenCrossOngoing)}`,
    `GoldenStrength ${formatBool(stoch.isGoldenCrossStrengthening)}`,
    `GoldenWeak ${formatBool(stoch.isGoldenCrossWeakening)}`,
    `DeadNew ${formatBool(stoch.isDeadCrossNew)}`,
    `DeadOngoing ${formatBool(stoch.isDeadCrossOngoing)}`,
    `DeadStrength ${formatBool(stoch.isDeadCrossStrengthening)}`,
    `DeadWeak ${formatBool(stoch.isDeadCrossWeakening)}`,
  ].join(", ");
};

const isMacdSignalUp = (macd) => macd.macdTrendUp && macd.signalTrendUp;
const isMacdSignalDown = (macd) => macd.macdTrendDown && macd.signalTrendDown;

const isStrategy2UpLong = (macd) => {
  return (
    isMacdSignalUp(macd) &&
    (macd.isGoldenCrossNew ||
      (macd.isGoldenCrossOngoing && !macd.isGoldenCrossWeakening) ||
      (macd.isDeadCrossOngoing && macd.isDeadCrossWeakening))
  );
};

const isStrategy2DownShort = (macd) => {
  return (
    isMacdSignalDown(macd) &&
    (macd.isDeadCrossNew ||
      (macd.isDeadCrossOngoing && !macd.isDeadCrossWeakening) ||
      (macd.isGoldenCrossOngoing && macd.isGoldenCrossWeakening))
  );
};

const isStrategy2StochLong = (stoch) => {
  return (
    stoch.valid &&
    (stoch.isGoldenCrossNew || stoch.isGoldenCrossOngoing) &&
    stoch.isGoldenCrossStrengthening &&
    stoch.diff >= 3
  );
};

const isStrategy2StochShort = (stoch) => {
  return (
    stoch.valid &&
    (stoch.isDeadCrossNew || stoch.isDeadCrossOngoing) &&
    stoch.isDeadCrossStrengthening &&
    stoch.diff <= -3
  );
};

export function strategy2({ closes = [], volumes = [], c15mCloses = [] }) {
  if (closes.length < 2 || volumes.length < 2 || c15mCloses.length < 35) {
    return emptySignal;
  }

  const latestVolume = volumes.at(-1);
  const prevVolume = volumes.at(-2);
  const isVolumeUp = latestVolume > prevVolume;
  if (!isVolumeUp) {
    return emptySignal;
  }
  const volumeInfo = formatVolumeInfo(prevVolume, latestVolume);

  const macd15m = analyzeMACD(c15mCloses);
  if (macd15m.newCoinInsufficientPrice) {
    return emptySignal;
  }

  const stoch15m = analyzeStochRSI(c15mCloses);
  if (!stoch15m.valid) {
    return emptySignal;
  }

  const upLong = isStrategy2UpLong(macd15m);
  const downShort = isStrategy2DownShort(macd15m);
  const stochLong = isStrategy2StochLong(stoch15m);
  const stochShort = isStrategy2StochShort(stoch15m);

  if (upLong && stochLong) {
    return {
      pass: true,
      volumeTrend: "LONG",
      info: [
        `Strategy2 LONG: 15m MACD rising + 15m StochRSI golden strengthening diff >= 3 + 1m volume up`,
        `  - 1m volume: ${volumeInfo}`,
        `  - 15m MACD: ${formatMacdInfo(macd15m)}`,
        `  - 15m StochRSI: ${formatStochRsiInfo(stoch15m)}`,
      ].join("\n"),
    };
  }

  if (downShort && stochShort) {
    return {
      pass: true,
      volumeTrend: "SHORT",
      info: [
        `Strategy2 SHORT: 15m MACD falling + 15m StochRSI dead strengthening diff <= -3 + 1m volume up`,
        `  - 1m volume: ${volumeInfo}`,
        `  - 15m MACD: ${formatMacdInfo(macd15m)}`,
        `  - 15m StochRSI: ${formatStochRsiInfo(stoch15m)}`,
      ].join("\n"),
    };
  }

  return emptySignal;
}

export function strategy2Exit({ c15mCloses = [], positionSide }) {
  if (c15mCloses.length < 35 || !["LONG", "SHORT"].includes(positionSide)) {
    return emptySignal;
  }

  const macd15m = analyzeMACD(c15mCloses);
  if (macd15m.newCoinInsufficientPrice) {
    return emptySignal;
  }

  const stoch15m = analyzeStochRSI(c15mCloses);
  if (!stoch15m.valid) {
    return emptySignal;
  }

  const longWeakening =
    positionSide === "LONG" &&
    (macd15m.isDeadCrossNew ||
      macd15m.macdTrendDown ||
      macd15m.signalTrendDown ||
      (macd15m.isGoldenCrossOngoing && macd15m.isGoldenCrossWeakening) ||
      isStrategy2StochShort(stoch15m));

  const shortWeakening =
    positionSide === "SHORT" &&
    (macd15m.isGoldenCrossNew ||
      macd15m.macdTrendUp ||
      macd15m.signalTrendUp ||
      (macd15m.isDeadCrossOngoing && macd15m.isDeadCrossWeakening) ||
      isStrategy2StochLong(stoch15m));

  if (!longWeakening && !shortWeakening) {
    return emptySignal;
  }

  return {
    pass: true,
    volumeTrend: positionSide === "LONG" ? "SHORT" : "LONG",
    info: [
      `Strategy2 EXIT: ${positionSide} momentum weakening on 15m MACD or opposite 15m StochRSI`,
      `  - 15m MACD: ${formatMacdInfo(macd15m)}`,
      `  - 15m StochRSI: ${formatStochRsiInfo(stoch15m)}`,
    ].join("\n"),
  };
}
