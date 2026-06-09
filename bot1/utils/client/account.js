import { safeRequest } from "../utils.js";
import { requestAsterV3 } from "./request.js";

/*

계정 정보 조회, 포지션 정보 조회 및 마진 타입/레버리지 변경 등 계정 관련 API 함수 모음

*/

// 계정 정보 조회 (퓨쳐잔고 및 사용 가능 금액)
export const getAccountInformation = async () => {
  const res = await safeRequest(() =>
    requestAsterV3("/fapi/v3/account", "GET"),
  );
  return res;
};

// 특정 또는 전체 심볼의 포지션 정보 조회 (+ 초기 marginType과 leverage 세팅 확인용)
export const getPositionInformation = async (symbol = null) => {
  const params = symbol ? { symbol } : {};
  const res = await safeRequest(() =>
    requestAsterV3("/fapi/v3/positionRisk", "GET", params),
  );

  return res;
};

// 마진 타입 변경 (Crossed / Isolated)
export const changeMarginType = async (symbol, marginType) => {
  return safeRequest(async () => {
    const params = {
      symbol,
      marginType, // "CROSSED" 또는 "ISOLATED"
    };
    const response = await requestAsterV3(
      "/fapi/v3/marginType",
      "POST",
      params,
    );
    return response;
  });
};

// 레버리지 배율 설정
export const changeInitialLeverage = async (symbol, leverage) => {
  return safeRequest(async () => {
    const params = {
      symbol,
      leverage: leverage.toString(),
    };
    const response = await requestAsterV3("/fapi/v3/leverage", "POST", params);
    return response;
  });
};

export async function getLeverageBracket(symbol) {
  const params = {};

  if (symbol) {
    params.symbol = symbol;
  }

  return await requestAsterV3("/fapi/v3/leverageBracket", "GET", params);
}

export async function getPositionRisk(symbol) {
  const params = {};

  if (symbol) {
    params.symbol = symbol;
  }

  return await requestAsterV3("/fapi/v3/positionRisk", "GET", params);
}
