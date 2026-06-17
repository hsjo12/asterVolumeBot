import {
  fetchTickAndMinNotionalValue,
  getUSDTFuturesSymbols,
  initLeverageAndMarginTypes,
  loadInitData,
} from "../utils/fetchCoins.js";
import {
  startPartialSellAllByTargetRoi,
  startPartialSellAllByTargetUsdt,
  startPartialSellForAllPosition,
  startPartialSellForSelectedPosition,
} from "../utils/partialSellUtils.js";
import { startEntryKlineWebsocket } from "../websocket/entryKlineWebsocket.js";
import { startUserInfo } from "../websocket/userInfoWebsocket.js";
import { loadSetupData, watchSetupData } from "./setupManager.js";
import { start24hChangeSymbolsUpdater } from "../utils/changeSymbolsUpdater.js";
import {
  applyStoredTradingStops,
  loadStatusData,
  startTradingStopReleaseWatcher,
} from "../storage/status.js";

const main = async () => {
  try {
    // 1. 설정 파일 로드
    await loadSetupData();
    await loadStatusData();
    await applyStoredTradingStops();

    // 설정 변경시 업데이트
    watchSetupData();
    startTradingStopReleaseWatcher();

    // 타켓 심볼 불러오기
    const targetSymbols = await getUSDTFuturesSymbols();

    // 심볼 틱 + 최소 구매가격 사이즈 불러오기
    await fetchTickAndMinNotionalValue();

    // 레버리지 및 마진 타입 설정
    await initLeverageAndMarginTypes({ symbols: targetSymbols });

    // Kline + Fr data 과거 데이터 로드
    await loadInitData(targetSymbols);

    // 사용자 정보 웹소켓 시작
    await startUserInfo();

    // Entry kline websocket start
    await startEntryKlineWebsocket();
    start24hChangeSymbolsUpdater();

    // 분할 판매 루프 시작 (설정이 이미 true인 경우)
    startPartialSellForAllPosition();
    startPartialSellForSelectedPosition();
    startPartialSellAllByTargetRoi();
    startPartialSellAllByTargetUsdt();
  } catch (error) {
    console.error("Error occurred:", error);
  }
};

main();
