import {
  analyzeMACD,
  isChopZone,
  macdPowerDown,
  macdPowerUp,
} from "./indicators/macd.js";

const emptySignal = {
  pass: false,
  volumeTrend: null,
  info: null,
};

const formatChange = (prevValue, latestValue) => {
  const diff = latestValue - prevValue;
  const percent =
    prevValue === 0 ? "N/A" : `${((diff / prevValue) * 100).toFixed(2)}%`;
  const sign = diff > 0 ? "+" : "";

  return `${prevValue} -> ${latestValue} (${sign}${diff.toFixed(2)}, ${percent})`;
};

const formatNumber = (value, digits = 4) => {
  return Number.isFinite(value) ? value.toFixed(digits) : "-";
};

const formatBool = (value) => (value ? "Y" : "N");

const formatMacdInfo = (macd) => {
  const values = [
    `MACD ${formatNumber(macd.macd)}`,
    `Signal ${formatNumber(macd.signal)}`,
    `Diff ${formatNumber(macd.diff)}`,
    `Hist ${formatNumber(macd.hist?.value)}`,
    `HistDelta ${formatNumber(macd.hist?.delta)}`,
    `HistRatio ${formatNumber(macd.hist?.ratio, 2)}`,
    `Zero ${macd.zeroLine?.position ?? "-"}`,
  ].join(", ");

  const crosses = [
    `GoldenNew ${formatBool(macd.isGoldenCrossNew)}`,
    `GoldenOngoing ${formatBool(macd.isGoldenCrossOngoing)}`,
    `GoldenStrength ${formatBool(macd.isGoldenCrossStrengthening)}`,
    `GoldenWeak ${formatBool(macd.isGoldenCrossWeakening)}`,
    `DeadNew ${formatBool(macd.isDeadCrossNew)}`,
    `DeadOngoing ${formatBool(macd.isDeadCrossOngoing)}`,
    `DeadStrength ${formatBool(macd.isDeadCrossStrengthening)}`,
    `DeadWeak ${formatBool(macd.isDeadCrossWeakening)}`,
  ].join(", ");

  return { values, crosses };
};

const formatSignalInfo = ({
  signalName,
  direction,
  volumeChange,
  priceChange,
  macdInfo,
}) => {
  return [
    `Strategy1 ${direction} 신호: ${signalName}`,
    `  - 거래량: ${volumeChange}`,
    `  - 가격: ${priceChange}`,
    `  - MACD: ${macdInfo.values}`,
    `  - Cross: ${macdInfo.crosses}`,
  ].join("\n");
};

export function strategy1({ closes, volumes }) {
  if (closes.length < 35 || volumes.length < 2) {
    return emptySignal;
  }

  const latestClose = closes.at(-1);
  const prevClose = closes.at(-2);
  const latestVolume = volumes.at(-1);
  const prevVolume = volumes.at(-2);

  const isPriceUp = latestClose > prevClose;
  const isVolumeUp = latestVolume > prevVolume;
  if (!isVolumeUp) return emptySignal;

  const macd = analyzeMACD(closes);
  if (macd.newCoinInsufficientPrice) {
    return emptySignal;
  }

  const isChop = isChopZone(macd);
  const priceChange = formatChange(prevClose, latestClose);
  const volumeChange = formatChange(prevVolume, latestVolume);
  const macdInfo = formatMacdInfo(macd);

  const isGoldenNewLongSignal =
    macd.isGoldenCrossNew && isPriceUp && !macd.isDeadCrossOngoing;

  if (isGoldenNewLongSignal) {
    return {
      pass: true,
      volumeTrend: "LONG",
      info: formatSignalInfo({
        signalName: "1분봉 MACD 골든 첫 발생 + 거래량 증가 + 가격 상승",
        direction: "LONG",
        volumeChange,
        priceChange,
        macdInfo,
      }),
    };
  }

  const isDeadWeakeningLongSignal =
    macd.isDeadCrossOngoing &&
    macd.isDeadCrossWeakening &&
    isPriceUp &&
    !isChop &&
    macdPowerUp(macd);

  if (isDeadWeakeningLongSignal) {
    return {
      pass: true,
      volumeTrend: "LONG",
      info: formatSignalInfo({
        signalName: "1분봉 MACD 데드 진행 약화 + 거래량 증가 + 가격 상승",
        direction: "LONG",
        volumeChange,
        priceChange,
        macdInfo,
      }),
    };
  }

  const isDeadNewShortSignal =
    macd.isDeadCrossNew && !isPriceUp && !macd.isGoldenCrossOngoing;

  if (isDeadNewShortSignal) {
    return {
      pass: true,
      volumeTrend: "SHORT",
      info: formatSignalInfo({
        signalName: "1분봉 MACD 데드 첫 발생 + 거래량 증가 + 가격 하락",
        direction: "SHORT",
        volumeChange,
        priceChange,
        macdInfo,
      }),
    };
  }

  const isGoldenWeakeningShortSignal =
    macd.isGoldenCrossOngoing &&
    macd.isGoldenCrossWeakening &&
    !isPriceUp &&
    !isChop &&
    macdPowerDown(macd);

  if (isGoldenWeakeningShortSignal) {
    return {
      pass: true,
      volumeTrend: "SHORT",
      info: formatSignalInfo({
        signalName: "1분봉 MACD 골든 진행 약화 + 거래량 증가 + 가격 하락",
        direction: "SHORT",
        volumeChange,
        priceChange,
        macdInfo,
      }),
    };
  }

  return emptySignal;
}
