import WebSocket from "ws";
import { Mutex } from "async-mutex";

import {
  fetchAllTheUserInfo,
  fetchUserAvailableUSDTAndOpenOrders,
  scheduleFetchAllTheUserInfo,
} from "../utils/fetchUserInfo.js";

import { reconnectWithDelay } from "../utils/utils.js";
import { client } from "../utils/client.js";
import { getSetup } from "../main/setupManager.js";
import { recordRealizedLoss } from "../storage/status.js";
import { removeSymbolsFromTrading } from "../utils/symbolCleanup.js";

let ws = null;
let listenKey = null;
let keepAliveTimer = null;
let reconnectTimer = null;
let heartbeatTimer = null;

const mutex = new Mutex();

// ===============================
// 🔥 listenKey 발급
// ===============================
async function createListenKey() {
  const { data } = await client.createListenKey();
  return data.listenKey;
}

// ===============================
// 🔥 listenKey keepalive
// ===============================
async function keepAlive() {
  try {
    await client.renewListenKey();
    console.log("🔄 유저웹소켓 키 재생성");
  } catch (err) {
    console.error("❌ 유저웹소켓 키 재발급 필요");
    await restart("KEEPALIVE_FAIL");
  }
}

function startKeepAlive() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);

  keepAliveTimer = setInterval(keepAlive, 30 * 60 * 1000);
}

// ===============================
// 🔥 WS 연결
// ===============================
async function connectWS() {
  if (ws) {
    try {
      ws.terminate();
    } catch {}
  }

  const url = `wss://fstream.asterdex.com/ws/${listenKey}`;

  ws = new WebSocket(url);

  let isAlive = false;

  // ---------------- OPEN
  await new Promise((resolve) => {
    ws.on("open", async () => {
      console.log("✅ 유저 웹소켓 구독 성공");

      isAlive = true;

      await fetchAllTheUserInfo(null, { renewAllStopLoss: true });

      startKeepAlive();
      resolve();
    });
  });

  // ---------------- MESSAGE
  ws.on("message", async (data) => {
    const raw = data.toString();

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    await mutex.runExclusive(async () => {
      // ACCOUNT
      if (msg.e === "ACCOUNT_UPDATE") {
        const reason = msg.a?.m;

        if (reason === "DEPOSIT" || reason === "WITHDRAW") {
          await fetchUserAvailableUSDTAndOpenOrders();
        }
      }

      // ORDER
      if (msg.e === "ORDER_TRADE_UPDATE") {
        const { X: status, x: executionType, o, rp, s: symbol } = msg.o;

        const { EXCLUDED_COIN_LIST } = getSetup();

        if (EXCLUDED_COIN_LIST.includes(symbol)) {
          await fetchUserAvailableUSDTAndOpenOrders();
          return;
        }

        if (status === "NEW" || status === "CANCELED") {
          await fetchUserAvailableUSDTAndOpenOrders();
        }

        if (status === "FILLED" || status === "PARTIALLY_FILLED") {
          if (
            status === "FILLED" &&
            executionType === "TRADE" &&
            Number(rp) < 0
          ) {
            const result = await recordRealizedLoss(symbol, rp);

            if (result.stopped) {
              console.log(
                `💥 ${symbol} 실현 손실 ${result.status.loss}회 도달. ${new Date(
                  result.status.stopTradingTime,
                ).toLocaleString("ko-KR", {
                  timeZone: "Asia/Seoul",
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                  hour12: false,
                })}까지 거래 중단.`,
              );
              await removeSymbolsFromTrading([symbol]);
            }
          }

          scheduleFetchAllTheUserInfo(symbol);
        }
      }
    });
  });

  // ---------------- CLOSE
  ws.on("close", (code, reason) => {
    console.warn("⚠️ WS CLOSED", code, reason?.toString());

    isAlive = false;

    scheduleReconnect();
  });

  // ---------------- ERROR
  ws.on("error", (err) => {
    console.error("❌ WS ERROR:", err.message);

    ws.close();
  });
}

// ===============================
// 🔥 재시작 (listenKey 재발급)
// ===============================
async function restart(reason) {
  console.warn("♻️ RESTART:", reason);

  if (ws) {
    try {
      ws.terminate();
    } catch {}
  }

  listenKey = await createListenKey();

  await connectWS();
}

// ===============================
// 🔥 재연결 (같은 listenKey)
// ===============================
function scheduleReconnect() {
  if (reconnectTimer) return;

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;

    console.log("🔁 reconnect...");

    await connectWS();
  }, 5000);
}

// ===============================
// 🚀 ENTRY
// ===============================
export async function startUserInfo() {
  listenKey = await createListenKey();

  await connectWS();
}

/*
 // ✅ 체결된 주문
  const account = (await client.getAccountInformationV3()).data;
[
    {
        symbol: 'LAYERUSDT',           // 거래하는 심볼 (예: LAYER/USDT 페어)
        positionSide: 'BOTH',          // 포지션 방향: 'BOTH'은 one-way 모드에서 단일 포지션 의미
        positionAmt: '249.7',          // 현재 보유한 계약 수량 (양수: 롱, 음수: 숏, 0: 미보유)
        unrealizedProfit: '3.30594809',// 현재 미실현 수익 (포지션 종료 전까지 실현되지 않은 수익)
        isolatedMargin: '0',           // 격리 마진 사용 시, 해당 포지션에 할당된 마진 (현재는 격리 안 함)
        notional: '503.23031809',      // 포지션의 명목 가치 (positionAmt * 현재가)
        isolatedWallet: '0',           // 격리 마진일 경우 해당 지갑 잔고 (isolatedMargin과 동일한 개념)
        initialMargin: '50.32303180',  // 포지션 개설 시 필요한 초기 증거금
        maintMargin: '10.06460636',    // 유지해야 할 최소 증거금 (미만으로 내려가면 청산 위험)
        updateTime: 1746522843840      // 포지션 정보가 마지막으로 업데이트된 시간 (timestamp, ms 단위)
    }
]


  // ✅ 미체결 주문
  const openOrders = (await client.getCurrentAllOpenOrders()).data;

[
    {
        orderId: 173012041,                // 바이낸스가 부여한 고유 주문 ID
        symbol: 'SIGNUSDT',                // 거래 심볼 (SIGN/USDT 페어)
        status: 'NEW',                     // 주문 상태: 'NEW'는 아직 체결되지 않은 상태
        clientOrderId: 'ios_6PbObnjrwq6ysWGaRxFn', // 사용자가 지정한 주문 식별자 (클라이언트 ID)
        price: '0.0800000',                // 지정가 주문의 희망 가격
        avgPrice: '0',                     // 체결된 평균 가격 (아직 체결 안 됐으므로 0)
        origQty: '125',                    // 주문한 원래 수량
        executedQty: '0',                  // 실제로 체결된 수량 (아직 없음)
        cumQuote: '0.0000000',             // 체결된 거래의 누적 quote 금액 (예: USDT 기준)
        timeInForce: 'GTC',                // 주문 유효 조건: GTC는 취소 전까지 유효
        type: 'LIMIT',                     // 주문 유형: 지정가 주문
        reduceOnly: false,                 // 포지션 축소만을 위한 주문인지 여부
        closePosition: false,              // 전체 포지션 종료를 위한 주문인지 여부
        side: 'SELL',                      // 매도 주문
        positionSide: 'BOTH',              // 포지션 방향: one-way 모드에서는 'BOTH'
        stopPrice: '0',                    // 스탑 가격 (지정가 주문이므로 없음)
        workingType: 'CONTRACT_PRICE',     // 작동 기준 가격: 계약 가격 기준
        priceProtect: false,               // 가격 보호 여부 (시장 급변 방지 설정)
        origType: 'LIMIT',                 // 원래의 주문 유형
        priceMatch: 'NONE',                // 가격 일치 설정 (거래소 내부 기능)
        selfTradePreventionMode: 'EXPIRE_MAKER', // 자기체결방지 모드 (체결되기 전에 maker 주문 만료됨)
        goodTillDate: 0,                   // 특정 시점까지 유효한 주문일 경우 timestamp (없음)
        time: 1746518375116,               // 주문 생성 시각 (Unix ms)
        updateTime: 1746518375116          // 주문이 마지막으로 갱신된 시간
    }

]


// ALGO_UPDATE (TP/SL 주문, 취소 발생)
{
  e: 'ALGO_UPDATE',
  T: 1767781794599,
  E: 1767781794599,
  o: {
    caid: 'dfll7A94FbZ8cmWYwUqxGq',
    aid: 4000000282717596,
    at: 'CONDITIONAL',
    o: 'STOP_MARKET',
    s: 'ENJUSDT',
    S: 'SELL',
    ps: 'BOTH',
    f: 'GTE_GTC',
    q: '0',
    X: 'CANCELED',
    ai: '',
    tp: '0.02953',
    p: '0',
    V: 'EXPIRE_MAKER',
    wt: 'CONTRACT_PRICE',
    pm: 'NONE',
    cp: true,
    pP: false,
    R: true,
    tt: 0,
    gtd: 0
  }
}
*/

/*

예약 주문 (LIMIT 주문)

1. ORDER_TRADE_UPDATE
  1-1. 주문이 등록될 때 발생 (x: NEW).
  1-2. 주문이 체결될 때 발생 (x: TRADE, X: FILLED).

2. TRADE_LITE
체결된 거래가 있을 때 발생.
내 주문과 관련된 체결도 포함됨.

즉시 체결 주문 (MARKET 주문)
1. ORDER_TRADE_UPDATE :체결된 주문에 대한 세부 정보가 발생 (x: TRADE, X: FILLED).
2. TRADE_LITE : 체결된 거래 정보가 발생.

TRADE_LITE 체결 이벤트 (시장에서 발생한 거래)
{
  e: 'TRADE_LITE',          // 이벤트 타입
  E: 1746603312079,         // 이벤트 수신 시간 (ms)
  T: 1746603312078,         // 거래 체결 시간 (ms)
  s: 'LAYERUSDT',           // 거래 심볼
  q: '52.9',                // 전체 주문 수량
  p: '1.890000',            // 지정 주문 가격 (원래 의도한 가격)
  m: false,                 // 메이커 여부 (false이면 테이커)
  c: 'ios_pW9kXGecSdDLz6U7vFuC', // 클라이언트 주문 ID
  S: 'BUY',                 // 주문 방향 - Long
  L: '1.809000',            // 체결된 가격
  l: '44.3',                // 이번 체결 수량
  t: 135781844,             // 체결 ID
  i: 1619924248             // 주문 ID
}

이벤트 종류	설명
ORDER_TRADE_UPDATE	주문 상태 변화 (신규, 체결 등)
{
  e: 'ORDER_TRADE_UPDATE',        // 이벤트 타입
  T: 1746603312078,               // 거래 발생 시간 (타임스탬프)
  E: 1746603312079,               // 이벤트 발생 시간 (타임스탬프)
  o: {                            // 주문 상세 정보
    s: 'LAYERUSDT',              // 거래 심볼 (예: LAYER/USDT)
    c: 'ios_pW9kXGecSdDLz6U7vFuC', // 클라이언트가 지정한 주문 ID
    S: 'BUY',                    // 주문 방향: BUY 또는 SELL
    o: 'LIMIT',                  // 주문 유형: LIMIT, MARKET 등
    f: 'GTC',                    // 주문 유효 기간 (GTC = Good Till Cancelled)
    q: '52.9',                   // 주문 수량
    p: '1.89',                   // 주문 가격
    ap: '0',                     // 체결된 평균 가격 (0이면 아직 미체결)
    sp: '0',                     // 스탑 가격 (조건부 주문일 경우 사용)
    x: 'NEW',                    // 현재 이벤트 타입: NEW (신규 주문 생성)
    X: 'NEW',                    // 주문 상태: NEW (미체결 상태)
    i: 1619924248,              // Aster가 부여한 주문 ID
    l: '0',                      // 최근 체결 수량 (0이면 아직 체결 없음)
    z: '0',                      // 누적 체결 수량
    L: '0',                      // 최근 체결 가격
    n: '0',                      // 최근 수수료
    N: 'USDT',                   // 수수료 자산
    T: 1746603312078,           // 주문 이벤트 발생 시간
    t: 0,                        // 최근 체결 트레이드 ID (0이면 없음)
    b: '99.981',                 // 현재 시장의 매수 잔량
    a: '0',                      // 현재 시장의 매도 잔량
    m: false,                    // 메이커 주문 여부 (false = taker)
    R: false,                    // 리듀스 온리 여부
    wt: 'CONTRACT_PRICE',        // 조건 가격 기준 (계약 가격)
    ot: 'LIMIT',                 // 원래 주문 타입
    ps: 'BOTH',                  // 포지션 모드 (BOTH = 양방향)
    cp: false,                   // 조건부 클로즈 여부
    rp: '0',                     // 실현 손익 (Realized PnL)
    pP: false,                   // 가격 보호 활성화 여부
    si: 0,                       // 주문 전략 ID
    ss: 0,                       // 주문 전략 유형
    V: 'EXPIRE_MAKER',           // 만료 전략 (Maker 만료)
    pm: 'NONE',                  // 마진 모드 (NONE = 일반)
    gtd: 0                       // 지정가 주문 만기 시간 (0 = 없음)
  }
}

ACCOUNT_UPDATE	계정의 자산 변동 정보
{
  e: 'ACCOUNT_UPDATE',       // 이벤트 타입 (계좌 정보 업데이트)
  T: 1746603312078,          // 거래 발생 시간 (타임스탬프, 서버 시간)
  E: 1746603312079,          // 이벤트 발생 시간 (타임스탬프, 수신 시간)
  a: {
    B: [ [Object] ],         // 계정 잔고 정보 배열 (Balance) – 코인별로 구성됨
    P: [ [Object] ],         // 포지션 정보 배열 (Position) – 심볼별로 구성됨
    m: 'ORDER'               // 업데이트 원인 (예: 'ORDER', 'FUNDING_FEE', 'TRANSFER' 등)
  }
}





*/
