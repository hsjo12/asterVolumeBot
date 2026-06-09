import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import { fileURLToPath } from "url";

// 경로 설정
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootFolderPath = path.join(__dirname, "..");
const dataFolderPath = path.join(rootFolderPath, "data");
const filePath = path.join(dataFolderPath, "tradeHistory.json");

// 전체 tradeHistory 읽기
export const readTradeHistory = async () => {
  // 1. 에러를 던지지 않고, 파일이 있는지 깔끔하게 true/false로 체크합니다.
  if (!fsSync.existsSync(filePath)) {
    // 2. 파일이 없다면 폴더와 빈 파일을 예쁘게 생성하고 바로 빈 객체를 반환합니다.
    await fs.mkdir(dataFolderPath, { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({}, null, 2), "utf8");
    return {};
  }

  // 3. 파일이 존재한다면 정상적으로 읽어옵니다.
  try {
    const content = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {}; // 혹시라도 파일 내용이 망가져서 JSON 파싱 에러가 날 경우를 대비한 안전장치
  }
};
// 심볼 1개 쓰기 (merge)
export const writeTradeHistoryBySymbol = async (symbol, state) => {
  try {
    await fs.mkdir(dataFolderPath, { recursive: true });

    let data = {};
    try {
      const content = await fs.readFile(filePath, "utf8");
      data = JSON.parse(content);
    } catch {
      data = {};
    }

    data[symbol] = state;

    await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.error(`❗ writeTradeHistoryBySymbol 오류 (${symbol}):`, err);
  }
};

// 여러 심볼 한번에 덮어쓰기
export const writeTradeHistoryBySymbols = async (updates) => {
  try {
    await fs.mkdir(dataFolderPath, { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(updates, null, 2), "utf8");
  } catch (err) {
    console.error("❗ writeTradeHistoryBySymbols 오류:", err);
  }
};

export const updateTradeHistoryBySymbol = async (symbol, symbolData) => {
  try {
    await fs.mkdir(dataFolderPath, { recursive: true });

    let parsedData = {};
    try {
      const content = await fs.readFile(filePath, "utf8");
      parsedData = JSON.parse(content);
    } catch {
      parsedData = {};
    }

    parsedData[symbol] = symbolData || { dca: 1, pyramiding: 0 };

    await fs.writeFile(filePath, JSON.stringify(parsedData, null, 2), "utf8");
  } catch (err) {
    console.error("❗ incrementLossCounter 오류:", err);
  }
};

// 심볼 1개 삭제
export const deleteTradeHistoryBySymbol = async (symbol) => {
  try {
    const content = await fs.readFile(filePath, "utf8");
    const data = content.trim() ? JSON.parse(content) : {};

    if (!Object.prototype.hasOwnProperty.call(data, symbol)) return;

    delete data[symbol];
    await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.error(`❗ deleteTradeHistoryBySymbol 오류 (${symbol}):`, err);
  }
};

// 여러 심볼 삭제
export const deleteTradeHistoryBySymbols = async (symbols) => {
  try {
    const content = await fs.readFile(filePath, "utf8");
    const data = content.trim() ? JSON.parse(content) : {};

    for (const symbol of symbols) {
      delete data[symbol];
    }

    await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.error("❗ deleteTradeHistoryBySymbols 오류:", err);
  }
};
