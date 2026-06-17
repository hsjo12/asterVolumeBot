import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  blockSymbolFromTrading,
  getSetup,
  unblockSymbolFromTrading,
} from "../main/setupManager.js";
import { getTargetSymbols } from "./symbols.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataFolderPath = path.join(__dirname, "../data");
const statusFilePath = path.join(dataFolderPath, "status.json");

let statusBySymbol;
let releaseWatcher = null;

const getDefaultStatus = () => ({
  loss: 0,
  stopTradingTime: 0,
});

const normalizeStatus = (status = {}) => ({
  loss: Number(status.loss) || 0,
  stopTradingTime: Number(status.stopTradingTime) || 0,
});

async function ensureStatusLoaded() {
  if (statusBySymbol != null) return;
  await loadStatusData();
}

async function writeStatusData() {
  await fs.mkdir(dataFolderPath, { recursive: true });
  await fs.writeFile(
    statusFilePath,
    JSON.stringify(statusBySymbol, null, 2),
    "utf8",
  );
}

export async function loadStatusData() {
  if (!fsSync.existsSync(statusFilePath)) {
    statusBySymbol = {};
    await writeStatusData();
    return statusBySymbol;
  }

  try {
    const content = await fs.readFile(statusFilePath, "utf8");
    const parsed = content.trim() ? JSON.parse(content) : {};
    statusBySymbol = Object.fromEntries(
      Object.entries(parsed).map(([symbol, status]) => [
        symbol,
        normalizeStatus(status),
      ]),
    );
  } catch {
    statusBySymbol = {};
  }

  return statusBySymbol;
}

export async function applyStoredTradingStops() {
  await ensureStatusLoaded();

  const now = Date.now();
  let changed = false;

  for (const [symbol, status] of Object.entries(statusBySymbol)) {
    if (status.stopTradingTime > now) {
      blockSymbolFromTrading(symbol);
      continue;
    }

    if (status.stopTradingTime > 0) {
      statusBySymbol[symbol] = getDefaultStatus();
      unblockSymbolFromTrading(symbol);
      changed = true;
    }
  }

  if (changed) await writeStatusData();
}

export async function recordRealizedLoss(symbol, realizedPnl) {
  await ensureStatusLoaded();

  const pnl = Number(realizedPnl);
  if (!Number.isFinite(pnl) || pnl >= 0) {
    return {
      stopped: false,
      status: statusBySymbol[symbol] ?? getDefaultStatus(),
    };
  }

  const { LOSS_COUNTER_TO_STOP_TRADING = 0, LOSS_STOP_TRADING_MINUTES = 60 } =
    getSetup();
  const stopThreshold = Number(LOSS_COUNTER_TO_STOP_TRADING);

  if (!Number.isFinite(stopThreshold) || stopThreshold <= 0) {
    return {
      stopped: false,
      status: statusBySymbol[symbol] ?? getDefaultStatus(),
    };
  }

  const current = normalizeStatus(statusBySymbol[symbol]);
  current.loss += 1;

  const alreadyStopped = current.stopTradingTime > Date.now();
  const shouldStop = !alreadyStopped && current.loss >= stopThreshold;

  if (shouldStop) {
    const stopMinutes = Number(LOSS_STOP_TRADING_MINUTES);
    const durationMs =
      (Number.isFinite(stopMinutes) && stopMinutes > 0 ? stopMinutes : 60) *
      60_000;
    // const durationMs =
    //   (Number.isFinite(stopMinutes) && stopMinutes > 0 ? stopMinutes : 60) *
    //   1_000;
    current.stopTradingTime = Date.now() + durationMs;
    blockSymbolFromTrading(symbol);
  }

  statusBySymbol[symbol] = current;
  await writeStatusData();

  return { stopped: shouldStop, status: current };
}

export async function releaseExpiredTradingStops() {
  await ensureStatusLoaded();

  const now = Date.now();
  const releasedSymbols = [];

  for (const [symbol, status] of Object.entries(statusBySymbol)) {
    if (status.stopTradingTime > 0 && status.stopTradingTime <= now) {
      statusBySymbol[symbol] = getDefaultStatus();
      unblockSymbolFromTrading(symbol);
      releasedSymbols.push(symbol);
    }
  }

  if (releasedSymbols.length > 0) {
    await writeStatusData();
  }

  return releasedSymbols;
}

export function startTradingStopReleaseWatcher() {
  if (releaseWatcher) return;

  releaseWatcher = setInterval(async () => {
    try {
      const releasedSymbols = await releaseExpiredTradingStops();
      if (releasedSymbols.length === 0) return;

      const [{ getUSDTFuturesSymbols }, { addNewSymbols }] = await Promise.all([
        import("../utils/fetchCoins.js"),
        import("../utils/symbolAdd.js"),
      ]);
      const newSymbols = await getUSDTFuturesSymbols(false);
      const currentSymbolSet = new Set(getTargetSymbols());
      const symbolsToAdd = releasedSymbols.filter(
        (symbol) =>
          newSymbols.includes(symbol) && !currentSymbolSet.has(symbol),
      );

      if (symbolsToAdd.length > 0) {
        await addNewSymbols(symbolsToAdd);
      }
    } catch (error) {
      console.error("거래 중단 해제 감시 오류:", error.message);
    }
  }, 30_000);
}
