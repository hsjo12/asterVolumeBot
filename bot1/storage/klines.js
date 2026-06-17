let c1mKline = {};
let entryKline = {};
let c15mKline = {};
let c1hKline = {};
let c4hKline = {};

export const deleteAllEntryKline = () => {
  entryKline = {};
};

export const updateEntryKline = (symbol, data) => {
  entryKline[symbol] = data;
};

export const getEntryKline = (symbol) => {
  return entryKline[symbol];
};

export const deleteAllC1mKline = () => {
  c1mKline = {};
};

export const updateC1mKline = (symbol, data) => {
  c1mKline[symbol] = data;
};

export const getC1mKline = (symbol) => {
  return c1mKline[symbol];
};

export const deleteAllC15mKline = () => {
  c15mKline = {};
};

export const updateC15mKline = (symbol, data) => {
  c15mKline[symbol] = data;
};

export const getC15mKline = (symbol) => {
  return c15mKline[symbol];
};

export const deleteAllC1hKline = () => {
  c1hKline = {};
};

export const updateC1hKline = (symbol, data) => {
  c1hKline[symbol] = data;
};

export const getC1hKline = (symbol) => {
  return c1hKline[symbol];
};

export const deleteAllC4hKline = () => {
  c4hKline = {};
};

export const updateC4hKline = (symbol, data) => {
  c4hKline[symbol] = data;
};

export const getC4hKline = (symbol) => {
  return c4hKline[symbol];
};
