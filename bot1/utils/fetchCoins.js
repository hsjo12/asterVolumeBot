import axios from "axios";
import pLimit from "p-limit";
import {
  getTargetSymbols,
  setMinNotionalValue,
  setTargetSymbols,
  setTickSize,
  storeLeverage,
} from "../storage/symbols.js";
import {
  getOpenOrderSymbols,
  getPositionSymbols,
} from "../storage/userState.js";
import { delay, renderProgress, safeRequest } from "./utils.js";
import { setLeverage, setMarginType } from "./positionUtils.js";
import {
  updateC15mKline,
  updateC1hKline,
  updateC1mKline,
  updateC4hKline,
  updateEntryKline,
} from "../storage/klines.js";
import { getSetup } from "../main/setupManager.js";
import { client, getLeverageBracket } from "./client.js";
import { getOpenAlgoTpSlOrders } from "./client/algoOrders.js";
import {
  getSafeAccountInformation,
  getSafeOpenOrders,
} from "./fetchUserInfo.js";

async function getConfiguredUSDTFuturesSymbols(updateState = true) {
  const { TARGET_SYMBOLS } = getSetup();

  try {
    const { data } = await safeRequest(
      axios.get,
      "https://fapi.asterdex.com/fapi/v1/exchangeInfo",
    );

    const configuredSymbols = data.symbols
      .filter((s) => s.status === "TRADING" && s.symbol.endsWith("USDT"))
      .map((s) => s.symbol)
      .filter((symbol) => TARGET_SYMBOLS.includes(symbol));

    if (updateState) {
      setTargetSymbols(configuredSymbols);
      console.log(`Configured symbols: ${configuredSymbols.length}`);
    }

    return configuredSymbols;

    // 심볼 오타 방지 위해, API에서 받아온 심볼과 TARGET_SYMBOLS 비교해서 존재하는 심볼만 필터링
    const allTheSymbols = data.symbols
      .filter((s) => s.status === "TRADING" && s.symbol.endsWith("USDT"))
      .map((s) => s.symbol)
      .filter((symbol) => TARGET_SYMBOLS.includes(symbol));

    // 핫 리로드 시에는 상태를 덮어쓰지 않고 "비교용 리스트"만 반환하도록 보호
    if (updateState) {
      setTargetSymbols(allTheSymbols);
      console.log(`총 심볼 : ${allTheSymbols.length}`);
    }

    return allTheSymbols;
  } catch (err) {
    console.error("Aster fetch error:", err.message);
    return [];
  }
}

export async function getUSDTFuturesSymbols(updateState = true) {
  const {
    TARGET_SYMBOLS = [],
    LEVERAGE,
    MAX_LEVERAGE = false,
    USE_ONLY_LEVERAGE_SYMBOLS = false,
    INCLUDE_TOP_24H_CHANGE_SYMBOLS = false,
    TOP_24H_CHANGE_SYMBOL_FROM = 0,
    TOP_24H_CHANGE_SYMBOL_TO = null,
    INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS = false,
    TOP_VOLUME_24H_CHANGE_SYMBOL_FROM = 0,
    TOP_VOLUME_24H_CHANGE_SYMBOL_TO = null,
    EXCLUDED_COIN_LIST = [],
  } = getSetup();

  try {
    const { data } = await safeRequest(
      axios.get,
      "https://fapi.asterdex.com/fapi/v1/exchangeInfo",
    );

    const tradableSymbols = data.symbols
      .filter((s) => s.status === "TRADING" && s.symbol.endsWith("USDT"))
      .map((s) => s.symbol);

    const tradableSymbolSet = await filterSymbolsByLeverage({
      symbols: tradableSymbols,
      leverage: LEVERAGE,
      maxLeverageMode: MAX_LEVERAGE,
      useOnlyLeverageSymbols: USE_ONLY_LEVERAGE_SYMBOLS,
    });

    const excludedSymbolSet = new Set(EXCLUDED_COIN_LIST);
    const isIncludedSymbol = (symbol) =>
      tradableSymbolSet.has(symbol) && !excludedSymbolSet.has(symbol);
    const fixedSymbols = TARGET_SYMBOLS.filter((symbol) =>
      isIncludedSymbol(symbol),
    );
    const changeSymbols = INCLUDE_TOP_24H_CHANGE_SYMBOLS
      ? await fetchTop24hChangeSymbols({
          from: TOP_24H_CHANGE_SYMBOL_FROM,
          to: TOP_24H_CHANGE_SYMBOL_TO,
          tradableSymbolSet,
          excludeSymbols: [...fixedSymbols, ...EXCLUDED_COIN_LIST],
        })
      : [];
    const volumeSymbols = INCLUDE_TOP_VOLUME_24H_CHANGE_SYMBOLS
      ? await fetchTop24hVolumeSymbols({
          from: TOP_VOLUME_24H_CHANGE_SYMBOL_FROM,
          to: TOP_VOLUME_24H_CHANGE_SYMBOL_TO,
          tradableSymbolSet,
          excludeSymbols: [
            ...fixedSymbols,
            ...changeSymbols,
            ...EXCLUDED_COIN_LIST,
          ],
        })
      : [];
    const activeUserSymbols = await fetchActiveUserSymbolsFromAster(
      tradableSymbolSet,
      excludedSymbolSet,
    );

    const allTheSymbols = [
      ...new Set([
        ...fixedSymbols,
        ...changeSymbols,
        ...volumeSymbols,
        ...activeUserSymbols,
      ]),
    ];

    if (updateState) {
      setTargetSymbols(allTheSymbols);
      console.log(`Target symbols: ${allTheSymbols.length}`);
    }

    return allTheSymbols;
  } catch (err) {
    console.error("Aster fetch error:", err.message);
    return [];
  }
}

async function fetchActiveUserSymbolsFromAster(
  tradableSymbolSet,
  excludedSymbolSet = new Set(),
) {
  const isIncludedSymbol = (symbol) =>
    tradableSymbolSet.has(symbol) && !excludedSymbolSet.has(symbol);
  const fallbackSymbols = [
    ...getPositionSymbols(),
    ...getOpenOrderSymbols(),
  ].filter(isIncludedSymbol);

  try {
    const [accountInfo, openOrders, openAlgoTpSlOrders] = await Promise.all([
      getSafeAccountInformation(),
      getSafeOpenOrders(),
      getOpenAlgoTpSlOrders(),
    ]);

    const positionSymbols = (accountInfo?.positions ?? [])
      .filter((position) => Number(position.positionAmt) !== 0)
      .map((position) => position.symbol);
    const openOrderSymbols = (openOrders ?? []).map((order) => order.symbol);
    const openAlgoOrderSymbols = (openAlgoTpSlOrders ?? []).map(
      (order) => order.symbol,
    );

    return [
      ...new Set([
        ...positionSymbols,
        ...openOrderSymbols,
        ...openAlgoOrderSymbols,
      ]),
    ].filter(isIncludedSymbol);
  } catch (err) {
    console.error(
      "Active user symbols fetch failed, using memory fallback:",
      err.message,
    );
    return [...new Set(fallbackSymbols)];
  }
}

async function filterSymbolsByLeverage({
  symbols,
  leverage,
  maxLeverageMode,
  useOnlyLeverageSymbols,
}) {
  const symbolSet = new Set(symbols);
  const targetLeverage = Number(leverage);

  if (
    !useOnlyLeverageSymbols ||
    maxLeverageMode ||
    !Number.isFinite(targetLeverage)
  ) {
    return symbolSet;
  }

  const brackets = await getLeverageBracket();
  const supportedSymbols = brackets
    .filter((bracket) => {
      const maxLeverage = Number(bracket.brackets?.[0]?.initialLeverage);

      return (
        symbolSet.has(bracket.symbol) &&
        Number.isFinite(maxLeverage) &&
        maxLeverage >= targetLeverage
      );
    })
    .map((bracket) => bracket.symbol);

  return new Set(supportedSymbols);
}

async function fetchActiveUserSymbolsFromBinance(
  tradableSymbolSet,
  excludedSymbolSet = new Set(),
) {
  const isIncludedSymbol = (symbol) =>
    tradableSymbolSet.has(symbol) && !excludedSymbolSet.has(symbol);
  const fallbackSymbols = [
    ...getPositionSymbols(),
    ...getOpenOrderSymbols(),
  ].filter(isIncludedSymbol);

  try {
    const [accountInfo, openOrders, openAlgoTpSlOrders] = await Promise.all([
      getSafeAccountInformation(),
      getSafeOpenOrders(),
      getOpenAlgoTpSlOrders(),
    ]);

    const positionSymbols = (accountInfo?.positions ?? [])
      .filter((position) => Number(position.positionAmt) !== 0)
      .map((position) => position.symbol);
    const openOrderSymbols = (openOrders ?? []).map((order) => order.symbol);
    const openAlgoOrderSymbols = (openAlgoTpSlOrders ?? []).map(
      (order) => order.symbol,
    );

    return [
      ...new Set([
        ...positionSymbols,
        ...openOrderSymbols,
        ...openAlgoOrderSymbols,
      ]),
    ].filter(isIncludedSymbol);
  } catch (err) {
    console.error(
      "Active user symbols fetch failed, using memory fallback:",
      err.message,
    );
    return [...new Set(fallbackSymbols)];
  }
}

async function fetchTop24hChangeSymbols({
  from = 0,
  to = null,
  tradableSymbolSet,
  excludeSymbols = [],
}) {
  try {
    const sliceFrom = Math.max(0, Number(from) || 0);
    const parsedTo = Number(to);
    const sliceTo =
      Number.isFinite(parsedTo) && parsedTo > sliceFrom ? parsedTo : undefined;
    const excludeSet = new Set(excludeSymbols);
    const { data } = await safeRequest(
      axios.get,
      "https://fapi.asterdex.com/fapi/v1/ticker/24hr",
    );

    return data
      .filter(
        (ticker) =>
          tradableSymbolSet.has(ticker.symbol) &&
          !excludeSet.has(ticker.symbol),
      )
      .sort(
        (a, b) =>
          Math.abs(Number(b.priceChangePercent)) -
          Math.abs(Number(a.priceChangePercent)),
      )
      .slice(sliceFrom, sliceTo)
      .map((ticker) => ticker.symbol);
  } catch (err) {
    console.error("24h change symbols fetch error:", err.message);
    return [];
  }
}

async function fetchTop24hVolumeSymbols({
  from = 0,
  to = null,
  tradableSymbolSet,
  excludeSymbols = [],
}) {
  try {
    const sliceFrom = Math.max(0, Number(from) || 0);
    const parsedTo = Number(to);
    const sliceTo =
      Number.isFinite(parsedTo) && parsedTo > sliceFrom ? parsedTo : undefined;
    const excludeSet = new Set(excludeSymbols);
    const { data } = await safeRequest(
      axios.get,
      "https://fapi.asterdex.com/fapi/v1/ticker/24hr",
    );

    return data
      .filter(
        (ticker) =>
          tradableSymbolSet.has(ticker.symbol) &&
          !excludeSet.has(ticker.symbol),
      )
      .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
      .slice(sliceFrom, sliceTo)
      .map((ticker) => ticker.symbol);
  } catch (err) {
    console.error("24h volume symbols fetch error:", err.message);
    return [];
  }
}

export async function fetchTickAndMinNotionalValue() {
  const res = await safeRequest(
    axios.get,
    "https://fapi.asterdex.com/fapi/v1/exchangeInfo",
  );

  res?.data?.symbols.forEach((info) => {
    // 1. Tick Size Update
    const tickSize = info.filters.find(
      (f) => f.filterType === "PRICE_FILTER",
    )?.tickSize;

    if (tickSize) {
      setTickSize(info.symbol, parseFloat(tickSize));
    }

    // 2. Min Notional (USDT) Update
    const minNotionalValue = info.filters.find(
      (f) => f.filterType === "MIN_NOTIONAL",
    )?.notional;

    if (minNotionalValue) {
      const parsedMinNotional = parseFloat(minNotionalValue);

      setMinNotionalValue(info.symbol, parsedMinNotional);
    }
  });
}

export const fetchKline = async (symbol, interval, limit) => {
  try {
    let { data } = await safeRequest(
      axios.get,
      "https://fapi.asterdex.com/fapi/v1/klines",
      {
        params: {
          symbol,
          interval,
          limit,
        },
      },
    );

    const timeStamps = [];
    const highs = [];
    const lows = [];
    const opens = [];
    const closes = [];
    const volumes = [];

    for (const c of data) {
      timeStamps.push(+c[0]);
      opens.push(+c[1]);
      highs.push(+c[2]);
      lows.push(+c[3]);
      closes.push(+c[4]);
      volumes.push(+c[5]);
    }

    return {
      timeStamps,
      opens,
      highs,
      lows,
      closes,
      volumes,
    };
  } catch (err) {
    console.error(`❌ ${symbol} ${interval} 데이터 로드 실패:`, err.message);
  }
};

const _updateC1mKline = async (symbol) => {
  const result = await fetchKline(symbol, "1m", 300);
  if (!result) return; // ✅ skip if null
  const { timeStamps, opens, highs, lows, closes, volumes } = result;

  updateC1mKline(symbol, {
    timeStamps,
    opens,
    highs,
    lows,
    closes,
    volumes,
  });
};

const _updateEntryKline = async (symbol) => {
  const { ENTRY_KLINE_INTERVAL = "1m" } = getSetup();

  const result = await fetchKline(symbol, ENTRY_KLINE_INTERVAL, 300);
  if (!result) return;
  const { timeStamps, opens, highs, lows, closes, volumes } = result;

  updateEntryKline(symbol, {
    timeStamps,
    opens,
    highs,
    lows,
    closes,
    volumes,
  });
};

const _updateC15mKline = async (symbol) => {
  const result = await fetchKline(symbol, "15m", 300);
  if (!result) return;
  const { timeStamps, opens, highs, lows, closes, volumes } = result;

  updateC15mKline(symbol, {
    timeStamps,
    opens,
    highs,
    lows,
    closes,
    volumes,
  });
};

const _updateC1hKline = async (symbol) => {
  const result = await fetchKline(symbol, "1h", 300);
  if (!result) return;
  const { timeStamps, opens, highs, lows, closes, volumes } = result;

  updateC1hKline(symbol, {
    timeStamps,
    opens,
    highs,
    lows,
    closes,
    volumes,
  });
};

const _updateC4hKline = async (symbol) => {
  const result = await fetchKline(symbol, "4h", 300);
  if (!result) return;
  const { timeStamps, opens, highs, lows, closes, volumes } = result;

  updateC4hKline(symbol, {
    timeStamps,
    opens,
    highs,
    lows,
    closes,
    volumes,
  });
};

////////////////////////////////////////////////////////////////////////////////
/////// INIT DATA //////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////

const BATCH_SIZE = 3; // 한 번에 처리할 심볼 수
const DELAY_BETWEEN_BATCHES = 3000; // 배치 간 대기(ms)

export const loadInitData = async (symbols) => {
  try {
    const limit = pLimit(BATCH_SIZE); // 한 번에 처리할 심볼 수 제한

    const { ENTRY_PRICE_MODE = 0, ENTRY_KLINE_INTERVAL = "1m" } = getSetup();
    const intervals = [
      { fn: _updateEntryKline, name: `${ENTRY_KLINE_INTERVAL} Kline` },
    ];

    if ([2, 3].includes(ENTRY_PRICE_MODE)) {
      intervals.push({ fn: _updateC15mKline, name: "15M Kline" });
    }

    if (ENTRY_PRICE_MODE === 1) {
      intervals.push({ fn: _updateC1hKline, name: "1H Kline" });
    }

    for (const { fn, name } of intervals) {
      let completed = 0;
      const total = symbols.length;

      const promises = symbols.map((symbol) =>
        limit(async () => {
          try {
            await fn(symbol);
          } catch (err) {
            // 에러는 stderr로
            process.stderr.write(
              `\n❌ ${symbol} ${name} 실패: ${err.message}\n`,
            );
          } finally {
            completed++;

            renderProgress({
              name,
              current: completed,
              total,
              symbol,
            });
          }
        }),
      );

      await Promise.all(promises);

      // interval 완료 메시지 (줄 고정)
      process.stdout.write(`\r✅ ${name} 로드 완료 (100%)`.padEnd(80) + "\n");

      // interval 간 안전 delay
      await delay(DELAY_BETWEEN_BATCHES);
    }
  } catch (err) {
    process.stderr.write(`\n❌ 초기 데이터 로드 전체 실패: ${err.message}\n`);
  }
};

export const initLeverageAndMarginTypes = async ({
  symbols: targetSymbols,
} = {}) => {
  try {
    const requestedSymbols = targetSymbols ?? getTargetSymbols();
    const requestedSymbolSet = new Set(requestedSymbols);

    if (requestedSymbolSet.size === 0) {
      return;
    }

    const [symbolConfigRes, bracketRes, exchangeInfoRes] = await Promise.all([
      client.getSymbolConfig(),
      getLeverageBracket(),
      safeRequest(axios.get, "https://fapi.asterdex.com/fapi/v1/exchangeInfo"),
    ]);

    const symbolConfigMap = new Map(
      symbolConfigRes.data.map((c) => [c.symbol, c]),
    );

    const bracketMap = new Map(bracketRes.map((b) => [b.symbol, b]));
    const {
      MAX_LEVERAGE,
      LEVERAGE,
      MARGIN_TYPE,
      EXCLUDED_COIN_LIST = [],
    } = getSetup();
    const excludedSymbolSet = new Set(EXCLUDED_COIN_LIST);
    const tradableSymbolSet = new Set(
      (exchangeInfoRes?.data?.symbols ?? [])
        .filter((s) => s.status === "TRADING" && s.symbol.endsWith("USDT"))
        .map((s) => s.symbol),
    );
    const symbols = bracketRes
      .map((b) => b.symbol)
      .filter(
        (symbol) =>
          tradableSymbolSet.has(symbol) &&
          !excludedSymbolSet.has(symbol) &&
          requestedSymbolSet.has(symbol),
      );

    const normalizeMarginType = (value) => {
      const normalized = String(value || "").toUpperCase();
      if (normalized === "CROSS") return "CROSSED";
      return normalized;
    };
    const getBracketMaxLeverageForNotional = (bracket, notionalValue) => {
      const brackets = bracket?.brackets ?? [];
      const notional = Number(notionalValue);
      if (!Number.isFinite(notional) || notional <= 0) {
        return brackets[0]?.initialLeverage;
      }

      const matchedBracket =
        brackets.find(
          (b) =>
            Number(b.notionalFloor) <= notional &&
            notional <= Number(b.notionalCap),
        ) ?? brackets.at(-1);

      return matchedBracket?.initialLeverage ?? brackets[0]?.initialLeverage;
    };

    let targets = [];
    for (const symbol of symbols) {
      const config = symbolConfigMap.get(symbol);
      const bracket = bracketMap.get(symbol);

      if (!bracket) continue;

      const maxLeverage = getBracketMaxLeverageForNotional(
        bracket,
        config?.maxNotionalValue,
      );
      if (!maxLeverage) continue;

      // 최대 레버리지 모드면, 최대 레버리지 아니라면, 타켓 LVERAGE보다 최대 레버리지가 작다면 최대레버지 아니라면 타겟 레버리지
      const targetLeverage = MAX_LEVERAGE
        ? maxLeverage
        : LEVERAGE > maxLeverage
          ? maxLeverage
          : LEVERAGE;

      const currentLeverage = Number(config?.leverage);
      const currentMarginType = normalizeMarginType(config?.marginType);
      const targetMarginType = normalizeMarginType(MARGIN_TYPE);
      const needsLeverageChange = !config || currentLeverage !== targetLeverage;
      const needsMarginTypeChange =
        !config || currentMarginType !== targetMarginType;

      if (needsLeverageChange || needsMarginTypeChange) {
        targets.push({
          symbol,
          targetLeverage,
          needsLeverageChange,
          needsMarginTypeChange,
        });
      }

      // 현재 적용된 모든 레버리지 저장 (LEVERAGE보다 작은 레버리지가 존재하기에)
      storeLeverage(symbol, targetLeverage);
    }

    if (targets.length === 0) {
      console.log("✅ 레버리지/마진 이미 모두 설정됨");
      return;
    }

    let completed = 0;
    let appliedCount = 0;
    let failedCount = 0;

    for (const {
      symbol,
      targetLeverage,
      needsLeverageChange,
      needsMarginTypeChange,
    } of targets) {
      try {
        const marginApplied = needsMarginTypeChange
          ? await setMarginType(symbol, { force: true })
          : false;
        const leverageApplied = needsLeverageChange
          ? await setLeverage(symbol, targetLeverage, { force: true })
          : false;

        if (marginApplied || leverageApplied) {
          appliedCount++;
          const applied = [
            marginApplied ? `margin ${MARGIN_TYPE}` : null,
            leverageApplied ? `leverage ${targetLeverage}배` : null,
          ]
            .filter(Boolean)
            .join(", ");
          console.log(`\n ⚙️ ${symbol} → ${applied} 적용`);
        } else {
          failedCount++;
        }

        await delay(200);
      } catch (err) {
        process.stderr.write(`\n❌ ${symbol} 설정 실패: ${err.message}\n`);
      } finally {
        completed++;

        renderProgress({
          name: "레버리지/마진",
          current: completed,
          total: targets.length,
          symbol,
        });
      }
    }

    const finalMessage =
      failedCount > 0
        ? `⚠️ 레버리지/마진 동기화 완료: 적용 ${appliedCount}, 실패/스킵 ${failedCount}`
        : `✅ 레버리지/마진 설정 완료 (100%)`;
    process.stdout.write(`\r${finalMessage}`.padEnd(80) + "\n");
  } catch (err) {
    process.stderr.write(`\n❌ 초기화 실패: ${err.message}\n`);
  }
};

////////////////////////////////////////////////////////////////////////////////
/////// LOAD DATA FOR WEBSOCKETS //////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////

async function processInBatches(symbols, updateFn, label) {
  for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
    const batch = symbols.slice(i, i + BATCH_SIZE);

    const results = await Promise.allSettled(
      batch.map(async (symbol) => {
        try {
          await updateFn(symbol);
          console.log(`✅ ${symbol} ${label} 로드 완료`);
        } catch (err) {
          console.error(`❌ ${symbol} ${label} 로드 실패:`, err.message);
          throw err;
        }
      }),
    );

    // 실패 결과 로그 요약
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.warn(
        `⚠️ ${label}: ${failed.length}개 실패 (${failed
          .map((f, idx) => batch[idx])
          .join(", ")})`,
      );
    }

    // 다음 배치 전 대기
    if (i + BATCH_SIZE < symbols.length) {
      await delay(DELAY_BETWEEN_BATCHES);
    }
  }
}

export const loadEntryKline = async (symbols) => {
  try {
    const { ENTRY_KLINE_INTERVAL = "1m" } = getSetup();
    await processInBatches(
      symbols,
      _updateEntryKline,
      `${ENTRY_KLINE_INTERVAL} Kline`,
    );
  } catch (err) {
    const { ENTRY_KLINE_INTERVAL = "1m" } = getSetup();

    console.error(
      `❌ 초기 데이터 로드 실패 (${ENTRY_KLINE_INTERVAL}):`,
      err.message,
    );
  }
};

export const loadC1mKline = async (symbols) => {
  try {
    await processInBatches(symbols, _updateC1mKline, "1m Kline");
  } catch (err) {
    console.error(`❌ 초기 데이터 로드 실패 (1m):`, err.message);
  }
};

export const loadC15mKline = async (symbols) => {
  try {
    await processInBatches(symbols, _updateC15mKline, "15m Kline");
  } catch (err) {
    console.error(`❌ 초기 데이터 로드 실패 (15m):`, err.message);
  }
};

export const loadC1hKline = async (symbols) => {
  try {
    await processInBatches(symbols, _updateC1hKline, "1h Kline");
  } catch (err) {
    console.error(`??珥덇린 ?곗씠??濡쒕뱶 ?ㅽ뙣 (1h):`, err.message);
  }
};

export const loadC4hKline = async (symbols) => {
  try {
    await processInBatches(symbols, _updateC4hKline, "4h Kline");
  } catch (err) {
    console.error(`??珥덇린 ?곗씠??濡쒕뱶 ?ㅽ뙣 (4h):`, err.message);
  }
};

export const loadKline = async (symbols, interval) => {
  try {
    await processInBatches(
      symbols,
      async (symbol) => {
        const { ENTRY_KLINE_INTERVAL = "1m" } = getSetup();

        if (interval === ENTRY_KLINE_INTERVAL) return _updateEntryKline(symbol);
        if (interval === "1m") return _updateC1mKline(symbol);
        if (interval === "15m") return _updateC15mKline(symbol);
        if (interval === "1h") return _updateC1hKline(symbol);
        if (interval === "4h") return _updateC4hKline(symbol);
        throw new Error(`Unsupported interval: ${interval}`);
      },
      `${interval} Kline`,
    );
  } catch (err) {
    console.error(`❌ 초기 데이터 로드 실패 (${interval}):`, err.message);
  }
};
