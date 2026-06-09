import {
  cancelAllOpenOrders,
  cancelOrder,
  changeInitialLeverage,
  changeMarginType,
  createOrder,
  fetchOpenOrders,
  getAccountInformation,
  getLeverageBracket as fetchLeverageBracket,
  getPositionInformation,
  requestAsterV3,
} from "./client/index.js";

const wrapData = async (promise) => ({ data: await promise });

export const client = {
  newOrder(symbol, side, type, options = {}) {
    return wrapData(
      createOrder({
        symbol,
        side,
        type,
        ...options,
      }),
    );
  },

  cancelOrder(symbol, options = {}) {
    return wrapData(cancelOrder({ symbol, ...options }));
  },

  cancelAllOpenOrders(symbol) {
    return wrapData(cancelAllOpenOrders({ symbol }));
  },

  getCurrentAllOpenOrders(symbol = null) {
    return wrapData(fetchOpenOrders(symbol));
  },

  getAccountInformationV3() {
    return wrapData(getAccountInformation());
  },

  getPositionInformationV3(symbol = null) {
    return wrapData(getPositionInformation(symbol));
  },

  getSymbolConfig() {
    return wrapData(getPositionInformation());
  },

  changeMarginType(symbol, marginType) {
    return wrapData(changeMarginType(symbol, marginType));
  },

  changeInitialLeverage(symbol, leverage) {
    return wrapData(changeInitialLeverage(symbol, leverage));
  },

  createListenKey() {
    return wrapData(requestAsterV3("/fapi/v3/listenKey", "POST"));
  },

  renewListenKey() {
    return wrapData(requestAsterV3("/fapi/v3/listenKey", "PUT"));
  },

  closeListenKey() {
    return wrapData(requestAsterV3("/fapi/v3/listenKey", "DELETE"));
  },
};

export async function getLeverageBracket(symbol) {
  return fetchLeverageBracket(symbol);
}

export async function getTotalAccountUSDT() {
  const account = await getAccountInformation();
  const futuresTotalUSDT = Number(account.totalMarginBalance ?? 0);

  return {
    totalUSDT: futuresTotalUSDT,
    spotUSDT: 0,
    futuresTotalUSDT,
    futuresWalletBalance: Number(account.totalWalletBalance ?? 0),
    futuresUnrealizedProfit: Number(account.totalUnrealizedProfit ?? 0),
  };
}
