const colorPnlLog = (message, pnl) => {
  const color = pnl >= 0 ? "\x1b[32m" : "\x1b[31m";
  const reset = "\x1b[0m";
  return `${color}${message}${reset}`;
};

console.log(colorPnlLog("[KST] TESTUSDT profit close: PnL 12.34, PnL 5.67%", 12.34));
console.log(colorPnlLog("[KST] TESTUSDT loss close: PnL -13.57, PnL -71.35%", -13.57));
console.log("normal console log after reset");
