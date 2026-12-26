export const toSen = (value) => Math.round(Number(value) * 100);

export const fromSen = (sen) => (Math.round(Number(sen)) / 100).toFixed(2);

export const formatMyRinggit = (value) =>
  `RM ${Number(value).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

export const addSen = (...values) => values.reduce((total, value) => total + toSen(value), 0);

export const subtractSen = (value, deduction) => toSen(value) - toSen(deduction);