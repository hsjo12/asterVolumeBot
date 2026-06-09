import nodemailer from "nodemailer";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import { getSetup } from "../main/setupManager.js";
import { getLeverage } from "../storage/symbols.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../.env") });

export function formatInfoReport(symbol, entryPrice, info) {
  if (!info) return "❌ ENTRY INFO NOT AVAILABLE";

  const formatPrice = (p) => {
    if (p === null || p === undefined) return "-";
    if (p >= 1) return p.toFixed(2);
    if (p >= 0.01) return p.toFixed(4);
    return p.toFixed(8);
  };

  const fmt = (n, digits = 4) =>
    n !== undefined && n !== null ? Number(n).toFixed(digits) : "-";

  const bool = (v) => (v ? "✅" : "❌");

  const getMacdLabel = (macd) => {
    if (!macd) return "-";
    if (macd.isGoldenCrossNew) return "골든NEW";
    if (macd.isGoldenCrossOngoing && macd.isGoldenCrossStrengthening)
      return "골든강화";
    if (macd.isGoldenCrossOngoing && macd.isGoldenCrossWeakening)
      return "골든약화";
    if (macd.isDeadCrossNew) return "데드NEW";
    if (macd.isDeadCrossOngoing && macd.isDeadCrossStrengthening)
      return "데드강화";
    if (macd.isDeadCrossOngoing && macd.isDeadCrossWeakening) return "데드약화";
    return "-";
  };

  const cond = info.conditions ?? {};
  const ind = info.indicators ?? {};
  const strategy = info.strategy ?? "";
  const isNewCoin = strategy === "STRICT_NEW_COIN_LONG";
  const dirLabel = strategy.includes("Short") ? "SHORT" : "LONG";

  let report = `
==============================
📊 ENTRY SIGNAL REPORT
==============================
📌 Symbol     : ${symbol}
📌 Strategy   : ${strategy}
📌 Direction  : ${dirLabel}
🎯 Entry Price: ${formatPrice(entryPrice)}
🧠 Reason     : ${info.reason ?? "조건 부합"}
⏰ Time       : ${new Date().toLocaleString("ko-KR")}
`;

  // ─── Long1 / Short1 ───────────────────────────────
  if (strategy.includes("Long1") || strategy.includes("Short1")) {
    const c4 = cond["4h"] ?? {};
    const c1 = cond["1h"] ?? {};
    const c15 = cond["15m"] ?? {};

    report += `
------------------------------
🛡️ 4H Filter
------------------------------
Pass          : ${bool(c4.pass)}
HardBear      : ${bool(c4.macd?.hardBear)}  HardBull: ${bool(c4.macd?.hardBull)}
StochRecover  : ${bool(c4.stoch?.recovering)}  StochFail: ${bool(c4.stoch?.failing)}
DeadNew       : ${bool(c4.macd?.isDeadCrossNew)}  GoldenNew: ${bool(c4.macd?.isGoldenCrossNew)}

------------------------------
📈 1H Trend
------------------------------
Pass          : ${bool(c1.pass)}
MACD          : ${bool(c1.macd?.condition)}  (${getMacdLabel(c1.macd)})  HistDelta: ${fmt(c1.macd?.histDelta)}
RSI           : ${bool(c1.rsi?.condition)}  DeadWeak: ${bool(c1.rsi?.isDeadCrossWeakening)}  GoldenStr: ${bool(c1.rsi?.isGoldenCrossStrengthening)}  RSI12: ${fmt(c1.rsi?.rsi12, 1)}
Stoch         : ${bool(c1.stoch?.condition)}  Value: ${fmt(c1.stoch?.value, 1)}

------------------------------
⚡ 15m Entry Trigger
------------------------------
Pass          : ${bool(c15.pass)}
MACD          : ${bool(c15.macd?.condition)}  (${getMacdLabel(c15.macd)})  HistDelta: ${fmt(c15.macd?.histDelta)}
RSI           : ${bool(c15.rsi?.condition)}  DeadWeak: ${bool(c15.rsi?.isDeadCrossWeakening)}  GoldenNew: ${bool(c15.rsi?.isGoldenCrossNew)}  RSI6: ${fmt(c15.rsi?.rsi6, 1)}
Stoch         : ${bool(c15.stoch?.condition)}  Value: ${fmt(c15.stoch?.value, 1)}  OB/OS: ${bool(c15.stoch?.isOverbought ?? c15.stoch?.isOversold)}

------------------------------
📡 Key Indicators
------------------------------
4H MACD Hist  : ${fmt(ind.c4hMacdHist)}
4H RSI12      : ${fmt(ind.c4hRsi, 1)}
4H Stoch K    : ${fmt(ind.c4hStoch?.value, 1)}  D: ${fmt(ind.c4hStoch?.ma, 1)}  diff: ${fmt(ind.c4hStoch?.diff, 1)}
1H EMA50      : ${formatPrice(ind.c1hEma50)}
1H RSI12      : ${fmt(ind.c1hRsi, 1)}
1H MACDDelta  : ${fmt(ind.c1hMacdDelta)}
1H Stoch K    : ${fmt(ind.c1hStoch?.value, 1)}  D: ${fmt(ind.c1hStoch?.ma, 1)}  diff: ${fmt(ind.c1hStoch?.diff, 1)}
15m MACDCond  : ${bool(ind.c15mMacdCondition)}
15m RSI6      : ${fmt(ind.c15mRsi, 1)}
15m Stoch K   : ${fmt(ind.c15mStoch?.value, 1)}  D: ${fmt(ind.c15mStoch?.ma, 1)}  diff: ${fmt(ind.c15mStoch?.diff, 1)}  CrossN: ${bool(ind.c15mStoch?.isGoldenNew ?? ind.c15mStoch?.isDeadNew)}
15m MACDDelta : ${fmt(ind.c15mMacdDelta)}
`;

    // ─── Long3 / Short3 ───────────────────────────────
  } else if (strategy.includes("Long3") || strategy.includes("Short3")) {
    const c4 = cond["4h"] ?? {};
    const c1 = cond["1h"] ?? {};
    const c15 = cond["15m"] ?? {};
    const isLong = strategy.includes("Long3");
    const structLabel = isLong ? "HigherLows" : "LowerHighs";
    const structData = isLong ? c1.higherLows : c1.lowerHighs;

    report += `
------------------------------
🛡️ 4H Gate
------------------------------
BB %B         : ${fmt(c4.bb?.percentB, 1)}%
Stoch Pass    : ${bool(c4.stoch?.pass)}  Diff: ${fmt(c4.stoch?.diff, 1)}
${isLong ? "DeadWeak" : "GoldenWeak"}      : ${bool(isLong ? c4.stoch?.isDeadWeakening : c4.stoch?.isGoldenWeakening)}  ${isLong ? "GoldenOngoing" : "DeadOngoing"} : ${bool(isLong ? c4.stoch?.isGoldenOngoing : c4.stoch?.isDeadOngoing)}

------------------------------
📈 1H Structure
------------------------------
${structLabel.padEnd(11)}: ${structData?.count ?? "-"} / ${structData?.outOf ?? 4}  Pass: ${bool(structData?.pass)}
BB %B         : ${fmt(c1.bb?.percentB, 1)}%  Rising: ${bool(c1.bb?.rising)}  Pass: ${bool(c1.bb?.pass)}
MACD          : ${bool(c1.macd?.pass)}
Stoch         : ${bool(c1.stoch?.pass)}  Value: ${fmt(c1.stoch?.value, 1)}

------------------------------
⚡ 15m Confirmation
------------------------------
BB %B         : ${fmt(c15.bb?.percentB, 1)}%  Pass: ${bool(c15.bb?.pass)}
MACD          : ${bool(c15.macd?.pass)}  Hist: ${fmt(c15.macd?.hist)}
Stoch         : ${bool(c15.stoch?.pass)}  Value: ${fmt(c15.stoch?.value, 1)}

------------------------------
📡 Key Indicators
------------------------------
4H BB %B      : ${fmt(c4.bb?.percentB, 1)}%
4H Stoch Diff : ${fmt(c4.stoch?.diff, 1)}
1H BB %B      : ${fmt(ind.c1hBBPercentB, 1)}%
1H Stoch      : ${fmt(ind.c1hStoch, 1)}
15m BB %B     : ${fmt(ind.c15mBBPercentB, 1)}%
15m MACD Hist : ${fmt(ind.c15mMacdHist)}
15m Stoch     : ${fmt(ind.c15mStoch, 1)}
`;

    // ─── Long4 / Short4 ───────────────────────────────
  } else if (strategy.includes("Long4") || strategy.includes("Short4")) {
    const c4 = cond["4h"] ?? {};
    const c1 = cond["1h"] ?? {};
    const c15 = cond["15m"] ?? {};
    const isLong = strategy.includes("Long4");

    report += `
------------------------------
🛡️ 4H Gate (NearMB)
------------------------------
%B Range OK   : ${bool(c4.nearMB)}  (%B: ${fmt(c4.percentB, 1)}%)
Stoch OK      : ${bool(c4.stochOk)}  StochRSI: ${fmt(c4.stochRSI, 1)}

------------------------------
📈 1H Pullback
------------------------------
Pass          : ${bool(c1.pass)}
BB %B         : ${fmt(c1.percentB, 1)}%  Threshold: ${fmt(c1.mbThreshold, 1)}  OK: ${bool(c1.bbOk)}
MACD          : ${bool(c1.macd?.pass)}
Stoch         : ${bool(c1.stoch?.pass)}  Diff: ${fmt(c1.stoch?.diff, 1)}
RSI           : ${bool(c1.rsi?.pass)}  ${isLong ? `DeadWeak: ${bool(c1.rsi?.isDeadWeakening)}  GoldenStr: ${bool(c1.rsi?.isGoldenStrengthening)}` : `GoldenWeak: ${bool(c1.rsi?.isGoldenWeakening)}  DeadStr: ${bool(c1.rsi?.isDeadStrengthening)}`}

------------------------------
⚡ 15m All 3 Sync
------------------------------
Pass          : ${bool(c15.pass)}
MACD          : ${bool(c15.macd?.pass)}
Stoch         : ${bool(c15.stoch?.pass)}  Diff: ${fmt(c15.stoch?.diff, 1)}
RSI           : ${bool(c15.rsi?.pass)}  RSI6: ${fmt(c15.rsi?.rsi6, 1)}  Prev: ${fmt(c15.rsi?.prevRsi6, 1)}

------------------------------
📡 Key Indicators
------------------------------
4H BB %B      : ${fmt(ind.c4hPercentB, 1)}%
4H StochRSI   : ${fmt(ind.c4hStochRSI, 1)}
1H BB %B      : ${fmt(ind.c1hPercentB, 1)}%
1H Stoch Diff : ${fmt(ind.c1hStochDiff, 1)}
1H RSI6       : ${fmt(ind.c1hRsi6, 1)}
15m Stoch Diff: ${fmt(ind.c15mStochDiff, 1)}
15m RSI6      : ${fmt(ind.c15mRsi6, 1)}
15m MACD Hist : ${fmt(ind.c15mMacdHist)}
`;

    // ─── New Coin ──────────────────────────────────────
  } else if (isNewCoin) {
    const c15 = cond["15m"] ?? {};
    const fin = cond.final ?? {};

    report += `
------------------------------
⚡ 15m Entry Trigger
------------------------------
Pass          : ${bool(c15.pass)}
MACD State    : ${getMacdLabel(c15.macd)}  [Condition: ${bool(c15.macd?.condition)}]
  HistDelta   : ${fmt(c15.macd?.histDelta)}
RSI Condition : ${bool(c15.rsi?.condition)}
  CrossN      : ${bool(c15.rsi?.isGoldenCrossNew)}  Ongoing: ${bool(c15.rsi?.isGoldenCrossOngoing)}
Stoch Cond    : ${bool(c15.stoch?.condition)}
  CrossN      : ${bool(c15.stoch?.isGoldenCrossNew)}  Ongoing: ${bool(c15.stoch?.isGoldenCrossOngoing)}  Weak: ${bool(c15.stoch?.isGoldenCrossWeakening)}
  Value       : ${fmt(c15.stoch?.value, 1)}  OB: ${bool(c15.stoch?.isOverbought)}

------------------------------
🏁 Final Decision
------------------------------
PASS          : ${bool(fin.pass)}
WasPullback   : ${bool(fin.wasPullback)}
TooVertical   : ${bool(fin.isTooVertical)}
CandleChange  : ${fmt(fin.candleChangePct, 2)}%

------------------------------
📡 Key Indicators
------------------------------
CurrentPrice  : ${formatPrice(ind.currentPrice)}
15m RSI6      : ${fmt(ind.c15mRsi, 1)}
15m Stoch     : ${fmt(ind.c15mStoch?.value, 1)}  GoldenNew: ${bool(ind.c15mStoch?.isGoldenNew)}
15m MACDDelta : ${fmt(ind.c15mMacdDelta)}
15m BB %B     : ${fmt(ind.c15mPercentB, 1)}%
`;
  }

  report += `
==============================
`;
  return report;
}
function formatExitReport(symbol, entryPrice, exitPrice, info) {
  if (!info) return "❌ EXIT INFO NOT AVAILABLE";

  const { LEVERAGE } = getSetup();
  const {
    strategy,
    reason,
    c4h = {},
    c1h = {},
    scores = {},
    positionSide,
    btcRiskLevel = 0,
  } = info;

  const formatPrice = (p) => {
    if (p === null || p === undefined) return "-";
    if (p >= 1) return p.toFixed(2);
    if (p >= 0.01) return p.toFixed(4);
    return p.toFixed(8);
  };

  const fmt = (n, digits = 2) =>
    n !== undefined && n !== null ? Number(n).toFixed(digits) : "-";

  const formatBool = (v) => (v ? "✅" : "❌");

  const btcRiskLabel =
    positionSide === "LONG"
      ? btcRiskLevel === 2
        ? "🔴 SHORT ACTIVE"
        : btcRiskLevel === 1
          ? "🟡 PAUSE / SHORT EMERGING"
          : "🟢 LONG ACTIVE / LONG EMERGING"
      : btcRiskLevel === 2
        ? "🔴 LONG ACTIVE"
        : btcRiskLevel === 1
          ? "🟡 PAUSE / LONG EMERGING"
          : "🟢 SHORT ACTIVE / SHORT EMERGING";

  // Score System 기반의 탈출인지 확인 (비상탈출/하드스탑/오버라이드 등은 score가 없을 수 있음)
  const isScoreSystem = strategy && strategy.includes("POWER_SCORE_EXIT");

  const rawProfit =
    positionSide === "LONG"
      ? ((exitPrice - entryPrice) / entryPrice) * 100
      : ((entryPrice - exitPrice) / entryPrice) * 100;

  const profitPercent = formatPercent(rawProfit);
  const profitWithLeverage = formatPercent(rawProfit * LEVERAGE);

  const profitEmoji = rawProfit >= 0 ? "📈" : "📉";
  const exitType = positionSide === "LONG" ? "LONG EXIT" : "SHORT EXIT";

  const crossLabel = positionSide === "LONG" ? "Dead" : "Golden";

  let report = `
==============================
📊 EXIT SIGNAL REPORT — ${symbol}
==============================
📝 Position Type : ${exitType}
🎯 Entry Price   : ${formatPrice(entryPrice)}
🎯 Exit Price    : ${formatPrice(exitPrice)}
${profitEmoji} Profit      : ${profitPercent}% (x${LEVERAGE} → ${profitWithLeverage}%)
⏰ Time          : ${new Date().toLocaleString("ko-KR")}

------------------------------
🛑 Exit Strategy
------------------------------
Strategy : ${strategy ?? "-"}
Reason   : ${reason ?? "-"}
`;

  // ─── Score System 기반 탈출이 아니면 (비상탈출 등) 간단하게 요약만 출력
  if (!isScoreSystem) {
    report += `
==============================
🏁 FINAL DECISION
==============================
✅ EMERGENCY / OVERRIDE EXIT EXECUTED
==============================
`;
    return report;
  }

  // ─── Score System 기반일 경우 상세 지표 출력
  const s4h = scores.s4h ?? 0;
  const s1h = scores.s1h ?? 0;
  const target1h = btcRiskLevel === 0 ? 5.0 : 3.5;
  const target4h = btcRiskLevel === 0 ? 3.0 : 1.5;
  const need4hLabel =
    btcRiskLevel >= 2 ? "❌ 면제" : `✅ 필수 (Target: ${target4h})`;

  report += `
------------------------------
📡 BTC Trend Context & Scores
------------------------------
Risk Level  : ${btcRiskLevel} / 2
Status      : ${btcRiskLabel}
1H Score    : ${fmt(s1h, 1)} / ${target1h.toFixed(1)}
4H Required : ${need4hLabel} ${btcRiskLevel < 2 ? `[Current: ${fmt(s4h, 1)}]` : ""}

------------------------------
⏰ 4H Context
------------------------------
Condition Pass : ${formatBool(c4h.pass)}

MACD
  Trigger        : ${formatBool(c4h.macd?.trigger)}
  ${crossLabel} New     : ${formatBool(c4h.macd?.deadNew ?? c4h.macd?.goldenNew)}
  ${crossLabel} Ongoing : ${formatBool(c4h.macd?.deadOngoing ?? c4h.macd?.goldenOngoing)}
  Weakening      : ${formatBool(c4h.macd?.gcWeakening ?? c4h.macd?.dcWeakening)}

RSI
  Trigger        : ${formatBool(c4h.rsi?.trigger)}
  ${crossLabel} New     : ${formatBool(c4h.rsi?.deadNew ?? c4h.rsi?.goldenNew)}
  ${crossLabel} Ongoing : ${formatBool(c4h.rsi?.deadOngoing ?? c4h.rsi?.goldenOngoing)}
  Value          : ${fmt(c4h.rsi?.value, 1)}

StochRSI
  Trigger        : ${formatBool(c4h.stoch?.trigger)}
  ${crossLabel} New     : ${formatBool(c4h.stoch?.deadNew ?? c4h.stoch?.goldenNew)}
  ${crossLabel} Ongoing : ${formatBool(c4h.stoch?.deadOngoing ?? c4h.stoch?.goldenOngoing)}
  Strengthening  : ${formatBool(c4h.stoch?.strengthening)}
  Value          : ${fmt(c4h.stoch?.value, 1)}

Bollinger Bands
  Trigger        : ${formatBool(c4h.bb?.trigger)}
  PercentB       : ${fmt(c4h.bb?.percentB, 1)}%

------------------------------
⏰ 1H Context
------------------------------
Condition Pass : ${formatBool(c1h.pass)}

MACD
  Trigger        : ${formatBool(c1h.macd?.trigger)}
  ${crossLabel} New     : ${formatBool(c1h.macd?.deadNew ?? c1h.macd?.goldenNew)}
  ${crossLabel} Ongoing : ${formatBool(c1h.macd?.deadOngoing ?? c1h.macd?.goldenOngoing)}
  Strengthening  : ${formatBool(c1h.macd?.strengthening)}

RSI
  Trigger        : ${formatBool(c1h.rsi?.trigger)}
  ${crossLabel} New     : ${formatBool(c1h.rsi?.deadNew ?? c1h.rsi?.goldenNew)}
  ${crossLabel} Ongoing : ${formatBool(c1h.rsi?.deadOngoing ?? c1h.rsi?.goldenOngoing)}
  Strengthening  : ${formatBool(c1h.rsi?.strengthening)}
  Value          : ${fmt(c1h.rsi?.value, 1)}

StochRSI
  Trigger        : ${formatBool(c1h.stoch?.trigger)}
  ${crossLabel} New     : ${formatBool(c1h.stoch?.deadNew ?? c1h.stoch?.goldenNew)}
  ${crossLabel} Ongoing : ${formatBool(c1h.stoch?.deadOngoing ?? c1h.stoch?.goldenOngoing)}
  Strengthening  : ${formatBool(c1h.stoch?.strengthening)}
  Value          : ${fmt(c1h.stoch?.value, 1)}

Bollinger Bands
  Trigger        : ${formatBool(c1h.bb?.trigger)}
  PercentB       : ${fmt(c1h.bb?.percentB, 1)}%

==============================
🏁 FINAL DECISION
==============================
✅ EXIT POSITION EXECUTED
==============================
`;

  return report;
}
function formatSimpleExitReport(symbol, entryPrice, exitPrice, positionSide) {
  const LEVERAGE = getLeverage(symbol);
  const formatPrice = (price) => {
    if (price >= 1) return price.toFixed(2);
    if (price >= 0.01) return price.toFixed(4);
    return price.toFixed(8);
  };

  const rawProfit =
    positionSide === "SHORT"
      ? ((entryPrice - exitPrice) / entryPrice) * 100
      : ((exitPrice - entryPrice) / entryPrice) * 100;

  const profitPercent = formatPercent(rawProfit);
  const profitWithLeverage = formatPercent(rawProfit * LEVERAGE);
  const profitEmoji = rawProfit >= 0 ? "📈" : "📉";

  return `
==============================
📊 EXIT SIGNAL REPORT — ${symbol}
==============================
📝 Position Type : ${positionSide ?? "-"}
🎯 Entry Price   : $${formatPrice(entryPrice)}
🎯 Exit Price    : $${formatPrice(exitPrice)}
${profitEmoji} Profit      : ${profitPercent}% (x${LEVERAGE} → ${profitWithLeverage}%)
⏰ Time          : ${new Date().toLocaleString("ko-KR")}
==============================
`;
}

const mailCooldownMap = new Map();
const MAIL_COOLDOWN = 10 * 60 * 1000; // 10분
export async function sendMail(
  symbol,
  entryPrice,
  info,
  exitPrice = null,
  exit = false,
) {
  try {
    const now = Date.now();

    // 쿨다운 체크
    const lastSent = mailCooldownMap.get(symbol) || 0;
    if (now - lastSent < MAIL_COOLDOWN) {
      console.log(
        `⏱ ${symbol} 메일 쿨다운 중 (${Math.round(
          (MAIL_COOLDOWN - (now - lastSent)) / 1000,
        )}초 남음)`,
      );
      return;
    }

    const text = exit
      ? formatExitReport(symbol, entryPrice, exitPrice, info)
      : formatInfoReport(symbol, entryPrice, info);

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });

    const mailOption1 = {
      from: process.env.EMAIL_USER,
      to: process.env.EMAIL_TO1,
      subject: exit
        ? `📉 ${symbol} EXIT SIGNAL`
        : `🌟 ${symbol} ENTRY SIGNAL 🌟`,
      text,
    };

    const result = await transporter.sendMail(mailOption1);
    console.log("✅ 메일 전송 완료:", result.response);

    // 전송 성공 시 마지막 전송 시간 갱신
    mailCooldownMap.set(symbol, now);
  } catch (error) {
    console.error("❌ 메일 전송 중 에러:", error.message);
  }
}

export async function sendMail2(
  symbol,
  entryPrice,
  exitPrice,
  positionSide,
  title,
) {
  try {
    const now = Date.now();

    // 쿨다운 체크
    const lastSent = mailCooldownMap.get(symbol) || 0;
    if (now - lastSent < MAIL_COOLDOWN) {
      console.log(
        `⏱ ${symbol} 메일 쿨다운 중 (${Math.round(
          (MAIL_COOLDOWN - (now - lastSent)) / 1000,
        )}초 남음)`,
      );
      return;
    }

    const text = formatSimpleExitReport(
      symbol,
      entryPrice,
      exitPrice,
      positionSide,
    );

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });

    const mailOption1 = {
      from: process.env.EMAIL_USER,
      to: process.env.EMAIL_TO1,
      subject: `📉 ${title} EXIT SIGNAL`,
      text,
    };

    const result = await transporter.sendMail(mailOption1);
    console.log("✅ 메일 전송 완료:", result.response);

    // 전송 성공 시 마지막 전송 시간 갱신
    mailCooldownMap.set(symbol, now);
  } catch (error) {
    console.error("❌ 메일 전송 중 에러:", error.message);
  }
}

export async function sendMail3(params) {
  try {
    const {
      symbol,
      _tradeAmount,
      _latestPrice,
      _stepSize,
      LEVERAGE,
      rawQuantity,
      quantity,
    } = params;

    const now = Date.now();

    // 쿨다운 체크
    const lastSent = mailCooldownMap.get(symbol) || 0;
    if (now - lastSent < MAIL_COOLDOWN) {
      console.log(
        `⏱ ${symbol} 메일 쿨다운 중 (${Math.round(
          (MAIL_COOLDOWN - (now - lastSent)) / 1000,
        )}초 남음)`,
      );
      return;
    }

    // 👉 에러 로그 그대로 메일 텍스트로 구성
    const text = `
[Quantity Error Detected]

symbol: ${symbol}
tradeAmount: ${_tradeAmount}
latestPrice: ${_latestPrice}
stepSize: ${_stepSize}
leverage: ${LEVERAGE}

rawQuantity: ${rawQuantity}
quantity: ${quantity}
`;

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });

    const mailOption1 = {
      from: process.env.EMAIL_USER,
      to: process.env.EMAIL_TO1,
      subject: `[ERROR] Quantity Issue - ${symbol}`,
      text,
    };

    const result = await transporter.sendMail(mailOption1);
    console.log("✅ 메일 전송 완료:", result.response);

    // 전송 성공 시 마지막 전송 시간 갱신
    mailCooldownMap.set(symbol, now);
  } catch (error) {
    console.error("❌ 메일 전송 중 에러:", error.message);
  }
}
const formatPercent = (value) => `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
