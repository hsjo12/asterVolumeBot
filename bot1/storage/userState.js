let userState = {
  usdtBalance: 0,
  openOrders: new Map(),
  positions: new Map(),
};
let openOrderSortedTimeList = []; // [["ETHUSDT", 5811884], ["BTCUSDT",587421]]

export const setFutureUSDTBalance = (_amount) => {
  userState.usdtBalance = _amount;
};

export const getFutureUSDTBalance = () => {
  return userState.usdtBalance;
};

export const setOpenOrders = (_symbol, _orderData) => {
  userState.openOrders.set(_symbol, _orderData);
};

export const getOpenOrders = (_symbol) => {
  return userState.openOrders.get(_symbol);
};
export const getOpenOrderSymbols = () => {
  return Array.from(userState.openOrders.keys());
};
export const hasOpenOrder = (symbol) => {
  return userState.openOrders.has(symbol);
};
export const getOpenOrderSortedTimeList = () => {
  return openOrderSortedTimeList;
};

export const captureSortedOpenOrderTime = () => {
  openOrderSortedTimeList = [...userState.openOrders.entries()]
    .map(([symbol, order]) => ({
      symbol,
      time: order.time,
      orderId: order.orderId,
    }))
    .sort((a, b) => a.time - b.time);
};

export const clearOpenOrders = () => {
  userState.openOrders.clear();
};

export const clearOpenOrder = (_symbol) => {
  userState.openOrders.delete(_symbol);
};

export const getTotalOpenOrder = () => {
  return userState.openOrders.size;
};

export const clearAllTheOpenOrders = () => {
  userState.openOrders.clear();
};

export const setPositions = (_symbol, _orderData) => {
  userState.positions.set(_symbol, _orderData);
};

export const getPosition = (_symbol) => {
  return userState.positions.get(_symbol);
};

export const hasPosition = (_symbol) => {
  return userState.positions.has(_symbol);
};

export const getPositionSymbols = () => {
  return Array.from(userState.positions.keys());
};

export const getCurrentPositionSymbols = () => {
  return Array.from(userState.positions.keys());
};

export const overwritePosition = (tempOpenPosition) => {
  userState.positions = tempOpenPosition;
};

export const getTotalPositions = () => {
  return userState.positions.size;
};
export const clearAllThePositions = () => {
  userState.positions.clear();
};
export const clearPosition = (_symbol) => {
  userState.positions.delete(_symbol);
};
