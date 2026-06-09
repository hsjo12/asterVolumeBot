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

const createSignal = ({ volumeTrend, info }) => ({
  pass: true,
  volumeTrend,
  info,
});

export function strategy0({ closes, volumes }) {
  if (closes.length < 2 || volumes.length < 2) {
    return emptySignal;
  }

  const latestClose = closes.at(-1);
  const prevClose = closes.at(-2);
  const latestVolume = volumes.at(-1);
  const prevVolume = volumes.at(-2);

  const isPriceUp = latestClose > prevClose;
  const isVolumeUp = latestVolume > prevVolume;

  const priceChange = formatChange(prevClose, latestClose);
  const volumeChange = formatChange(prevVolume, latestVolume);

  if (isVolumeUp && isPriceUp) {
    return createSignal({
      volumeTrend: "LONG",
      info: `Strategy0: 거래량 증가 ${volumeChange} + 가격 상승 ${priceChange} -> LONG`,
    });
  }

  if (isVolumeUp && !isPriceUp) {
    return createSignal({
      volumeTrend: "SHORT",
      info: `Strategy0: 거래량 증가 ${volumeChange} + 가격 하락 ${priceChange} -> SHORT`,
    });
  }

  if (!isVolumeUp && isPriceUp) {
    return createSignal({
      volumeTrend: "SHORT",
      info: `Strategy0: 거래량 감소 ${volumeChange} + 가격 상승 ${priceChange} -> SHORT`,
    });
  }

  return createSignal({
    volumeTrend: "LONG",
    info: `Strategy0: 거래량 감소 ${volumeChange} + 가격 하락 ${priceChange} -> LONG`,
  });
}
