/**
 * 技术面评分卡
 *
 * 借鉴 chjm-ai/stock-daily-analysis-skill（MIT）的输出结构：
 * 均线 / MACD / RSI / 乖离率 / 量能 → 分项打分 → 综合信号。
 * 指标数值全部用服务端已拉到的真实日 K 计算，不执行上游 Python 脚本。
 */

const TECH_INTENT_RE =
  /技术面|技术指标|指标|MACD|RSI|KDJ|BOLL|均线|评分|信号|超买|超卖|金叉|死叉|乖离|量比|多头排列|空头排列/i;

export function needsTechScore(text) {
  return TECH_INTENT_RE.test(String(text || ""));
}

function ema(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i += 1) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function sma(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((sum, value) => sum + value, 0) / period;
}

/** Wilder RSI */
function rsi(closes, period) {
  if (closes.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    const up = Math.max(diff, 0);
    const down = Math.max(-diff, 0);
    avgGain = (avgGain * (period - 1) + up) / period;
    avgLoss = (avgLoss * (period - 1) + down) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/** 返回指标对象；数据不足的指标返回 null */
export function calcIndicators(rows) {
  if (!Array.isArray(rows) || rows.length < 30) return null;
  const closes = rows.map((row) => row.close);
  const volumes = rows.map((row) => row.volume).filter((value) => value > 0);
  const last = closes[closes.length - 1];

  const ma5 = sma(closes, 5);
  const ma10 = sma(closes, 10);
  const ma20 = sma(closes, 20);
  const ma60 = sma(closes, 60);

  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const difSeries = ema12.map((value, index) => value - (ema26[index] ?? value));
  const deaSeries = ema(difSeries, 9);
  const dif = difSeries[difSeries.length - 1];
  const dea = deaSeries[deaSeries.length - 1];
  const hist = 2 * (dif - dea);
  const prevHist = 2 * (difSeries[difSeries.length - 2] - deaSeries[deaSeries.length - 2]);

  const rsi6 = rsi(closes, 6);
  const rsi14 = rsi(closes, 14);

  const bias = (period) => {
    const average = sma(closes, period);
    return average ? ((last - average) / average) * 100 : null;
  };

  const vol5 = sma(volumes, 5);
  const vol20 = sma(volumes, 20);

  return {
    bars: rows.length,
    close: last,
    ma5,
    ma10,
    ma20,
    ma60,
    dif,
    dea,
    hist,
    prevHist,
    rsi6,
    rsi14,
    bias6: bias(6),
    bias20: bias(20),
    vol5,
    vol20,
    volumeRatio: vol5 && vol20 ? vol5 / vol20 : null
  };
}

function formatPrice(value) {
  if (value == null) return "暂缺";
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(1);
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(3);
}

function formatPct(value, digits = 2) {
  if (value == null) return "暂缺";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

/** 分项打分，返回 { total, label, parts } */
export function scoreIndicators(ind) {
  const parts = [];
  let total = 0;

  // 均线 30 分
  let maScore = 0;
  const maChecks = [
    [ind.close > ind.ma5, 6],
    [ind.ma5 > ind.ma10, 6],
    [ind.ma10 > ind.ma20, 6],
    [ind.close > ind.ma20, 6],
    [ind.ma60 != null && ind.ma20 > ind.ma60, 6]
  ];
  for (const [pass, point] of maChecks) if (pass) maScore += point;
  if (ind.ma60 == null) maScore = Math.round((maScore / 24) * 30);
  parts.push({ key: "均线", score: maScore, max: 30 });

  // MACD 25 分
  let macdScore = 0;
  if (ind.dif > ind.dea) macdScore += 10;
  if (ind.hist > 0 && ind.hist > ind.prevHist) macdScore += 8;
  if (ind.dif > 0) macdScore += 7;
  parts.push({ key: "MACD", score: macdScore, max: 25 });

  // RSI 20 分
  let rsiScore = 6;
  if (ind.rsi14 != null) {
    if (ind.rsi14 >= 50 && ind.rsi14 < 70) rsiScore = 20;
    else if (ind.rsi14 >= 40 && ind.rsi14 < 50) rsiScore = 14;
    else if (ind.rsi14 >= 70 && ind.rsi14 < 80) rsiScore = 12;
    else if (ind.rsi14 >= 80) rsiScore = 4;
    else if (ind.rsi14 >= 30) rsiScore = 8;
  }
  parts.push({ key: "RSI", score: rsiScore, max: 20 });

  // 量能 15 分
  let volScore = 5;
  const ratio = ind.volumeRatio;
  if (ratio != null) {
    if (ratio >= 1 && ratio < 1.6) volScore = 15;
    else if (ratio >= 1.6 && ratio < 2.2) volScore = 10;
    else if (ratio >= 0.7 && ratio < 1) volScore = 9;
    else if (ratio >= 2.2) volScore = 5;
    else volScore = 5;
  }
  parts.push({ key: "量能", score: volScore, max: 15 });

  // 乖离 10 分
  let biasScore = 4;
  if (ind.bias20 != null) {
    const abs = Math.abs(ind.bias20);
    if (abs <= 5) biasScore = 10;
    else if (abs <= 10) biasScore = 6;
    else biasScore = 2;
  }
  parts.push({ key: "乖离", score: biasScore, max: 10 });

  total = parts.reduce((sum, part) => sum + part.score, 0);
  const label =
    total >= 80
      ? "强势"
      : total >= 65
        ? "偏强"
        : total >= 50
          ? "中性"
          : total >= 35
            ? "偏弱"
            : "弱势";

  return { total, label, parts };
}

function formatWan(value, digits = 2) {
  if (value == null) return "暂缺";
  if (Math.abs(value) >= 1e8) return `${(value / 1e8).toFixed(digits)} 亿`;
  if (Math.abs(value) >= 1e4) return `${(value / 1e4).toFixed(digits)} 万`;
  return String(Math.round(value));
}

function formatTwo(value) {
  return value == null ? "暂缺" : value.toFixed(2);
}

/**
 * 生成技术面评分卡提示词（需要至少 60 根日 K 才能算 MA60）
 */
export function buildTechScoreBlock(stock, rows) {
  const ind = calcIndicators(rows);
  if (!ind) {
    return "【技术面评分卡】可用日 K 不足 30 根，无法计算均线与 MACD；请明确告诉用户样本不足，不要编造指标数值。";
  }

  const score = scoreIndicators(ind);
  const maText = [
    `MA5 ${formatPrice(ind.ma5)}`,
    `MA10 ${formatPrice(ind.ma10)}`,
    `MA20 ${formatPrice(ind.ma20)}`,
    ind.ma60 != null ? `MA60 ${formatPrice(ind.ma60)}` : "MA60 样本不足"
  ].join(" / ");

  const alignment =
    ind.ma5 > ind.ma10 && ind.ma10 > ind.ma20 && ind.close > ind.ma5
      ? "多头排列"
      : ind.ma5 < ind.ma10 && ind.ma10 < ind.ma20 && ind.close < ind.ma5
        ? "空头排列"
        : "均线纠缠";

  const macdText =
    ind.hist > 0 && ind.hist > ind.prevHist
      ? "金叉且红柱走强"
      : ind.hist > 0
        ? "金叉但红柱缩短"
        : ind.hist < 0 && ind.hist < ind.prevHist
          ? "死叉且绿柱走强"
          : "死叉但绿柱收窄";

  const rsiText =
    ind.rsi14 == null
      ? "暂缺"
      : ind.rsi14 >= 70
        ? "超买区"
        : ind.rsi14 <= 30
          ? "超卖区"
          : ind.rsi14 >= 50
            ? "偏强未超买"
            : "偏弱";

  const volText =
    ind.volumeRatio == null
      ? "量能暂缺"
      : ind.volumeRatio >= 1.6
        ? "明显放量"
        : ind.volumeRatio >= 1
          ? "温和放量"
          : ind.volumeRatio >= 0.7
            ? "量能持平"
            : "缩量";

  const lines = [
    `【技术面评分卡】基于最近 ${ind.bars} 根日 K 计算，标的：${stock.name || stock.code}（${stock.code}）`,
    `综合信号 ${score.total}/100（${score.label}）：均线 ${score.parts[0].score}/30、MACD ${score.parts[1].score}/25、RSI ${score.parts[2].score}/20、量能 ${score.parts[3].score}/15、乖离 ${score.parts[4].score}/10`,
    `· 均线：收盘 ${formatPrice(ind.close)}，${maText}，${alignment}`,
    `· MACD：DIF ${formatTwo(ind.dif)} / DEA ${formatTwo(ind.dea)} / 柱 ${formatTwo(ind.hist)}（${macdText}）`,
    `· RSI：RSI6 ${ind.rsi6 == null ? "暂缺" : ind.rsi6.toFixed(1)} / RSI14 ${ind.rsi14 == null ? "暂缺" : ind.rsi14.toFixed(1)}（${rsiText}）`,
    `· 量能：5 日均量 ${formatWan(ind.vol5)}手 / 20 日均量 ${formatWan(ind.vol20)}手，量比 ${ind.volumeRatio == null ? "暂缺" : ind.volumeRatio.toFixed(2)}（${volText}）`,
    `· 乖离：BIAS6 ${formatPct(ind.bias6)} / BIAS20 ${formatPct(ind.bias20)}`,
    "使用要求：评分只反映技术面状态，不含基本面与消息面；回答时说明依据的是哪几项，分数低于 50 时提示「技术面偏弱」，不要用评分替代风险判断，也不要把评分当买卖指令。"
  ];

  return lines.join("\n");
}