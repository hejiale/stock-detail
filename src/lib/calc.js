/** 计算工具：定投、复利、基金费用、可转债、再平衡 */

export function futureValue({ principal = 0, monthly = 0, annualRate = 0, years = 0 }) {
  const months = Math.max(0, Math.round(Number(years) * 12));
  const rate = Number(annualRate) / 100 / 12;
  let value = Number(principal) || 0;
  for (let i = 0; i < months; i += 1) {
    value = value * (1 + rate) + (Number(monthly) || 0);
  }
  const invested = (Number(principal) || 0) + (Number(monthly) || 0) * months;
  return {
    months,
    invested,
    value,
    profit: value - invested,
    returnPct: invested > 0 ? ((value - invested) / invested) * 100 : 0
  };
}

function maxDrawdown(points) {
  let peak = -Infinity;
  let worst = 0;
  (points || []).forEach((point) => {
    const value = Number(point.value);
    if (!Number.isFinite(value)) return;
    peak = Math.max(peak, value);
    if (peak > 0) worst = Math.min(worst, (value - peak) / peak);
  });
  return worst * 100;
}

/**
 * 用基金历史净值模拟按月定投。
 * chart 为 loadFundDetail 返回的 [{ date, nav }]，按时间升序。
 */
export function simulateFundDca({ chart = [], monthly = 1000, years = 3 }) {
  const now = new Date();
  const start = new Date(now);
  start.setFullYear(start.getFullYear() - Math.max(1, Number(years) || 1));
  const rows = (chart || [])
    .filter((row) => row?.date && Number(row.nav) > 0)
    .map((row) => ({ date: String(row.date), nav: Number(row.nav) }))
    .filter((row) => {
      const time = new Date(`${row.date}T00:00:00`).getTime();
      return Number.isFinite(time) && time >= start.getTime();
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  if (!rows.length) {
    return { months: 0, invested: 0, value: 0, profit: 0, returnPct: 0, maxDrawdown: 0, points: [] };
  }

  const monthlyRows = [];
  let lastMonth = "";
  rows.forEach((row) => {
    const month = row.date.slice(0, 7);
    if (month !== lastMonth) {
      monthlyRows.push(row);
      lastMonth = month;
    }
  });

  let units = 0;
  let invested = 0;
  const points = [];
  monthlyRows.forEach((row, index) => {
    units += Number(monthly) / row.nav;
    invested += Number(monthly);
    points.push({
      label: row.date,
      value: units * row.nav,
      invested,
      nav: row.nav,
      month: index + 1
    });
  });

  const last = rows[rows.length - 1];
  const finalValue = units * last.nav;
  return {
    months: monthlyRows.length,
    invested,
    value: finalValue,
    profit: finalValue - invested,
    returnPct: invested > 0 ? ((finalValue - invested) / invested) * 100 : 0,
    maxDrawdown: maxDrawdown(points),
    points,
    lastDate: last.date,
    lastNav: last.nav
  };
}

export function calcFundFee({
  amount = 10000,
  subscribeRate = 1.5,
  redeemRate = 0.5,
  salesServiceRate = 0,
  holdingDays = 30,
  annualReturn = 0
}) {
  const principal = Number(amount) || 0;
  const subscriptionFee = principal * (Number(subscribeRate) / 100);
  const netPrincipal = principal - subscriptionFee;
  const growth = netPrincipal * (Number(annualReturn) / 100) * (Number(holdingDays) / 365);
  const beforeRedeem = netPrincipal + growth;
  const redemptionFee = beforeRedeem * (Number(redeemRate) / 100);
  const salesServiceFee =
    netPrincipal * (Number(salesServiceRate) / 100) * (Number(holdingDays) / 365);
  const received = beforeRedeem - redemptionFee - salesServiceFee;
  return {
    subscriptionFee,
    redemptionFee,
    salesServiceFee,
    received,
    profit: received - principal,
    returnPct: principal > 0 ? ((received - principal) / principal) * 100 : 0
  };
}

export function calcConvertible({
  conversionPrice = 10,
  stockPrice = 12,
  bondPrice = 120,
  remainingYears = 3,
  couponRate = 1.5
}) {
  const cp = Number(conversionPrice) || 0;
  const sp = Number(stockPrice) || 0;
  const bp = Number(bondPrice) || 0;
  const years = Number(remainingYears) || 0;
  const coupon = Number(couponRate) || 0;
  const conversionValue = cp > 0 ? (100 / cp) * sp : 0;
  const premium = conversionValue > 0 ? ((bp - conversionValue) / conversionValue) * 100 : null;
  const doubleLow = premium == null ? null : bp + Math.max(0, premium);
  const totalCoupon = 100 * (coupon / 100) * years;
  const ytm =
    bp > 0 && years > 0
      ? (((100 + totalCoupon - bp) / bp) / years) * 100
      : null;
  return { conversionValue, premium, doubleLow, totalCoupon, ytm };
}

export function calcRebalance({ total = 100000, targets = [], current = [] }) {
  const totalValue = Number(total) || 0;
  return (targets || []).map((target, index) => {
    const weight = Number(target.weight) || 0;
    const currentValue = Number(current[index]) || 0;
    const targetValue = totalValue * (weight / 100);
    return {
      name: target.name || `资产 ${index + 1}`,
      weight,
      current: currentValue,
      target: targetValue,
      action: targetValue - currentValue
    };
  });
}
