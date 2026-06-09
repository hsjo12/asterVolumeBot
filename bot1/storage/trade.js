const tradeSafeGuardSet = new Set();

export const addTradeSafeGuard = (symbol) => {
  tradeSafeGuardSet.add(symbol);
};

export const deleteTradeSafeGuard = (symbol) => {
  tradeSafeGuardSet.delete(symbol);
};

export const isTradeSafeGuardOn = (symbol) => {
  return tradeSafeGuardSet.has(symbol);
};
