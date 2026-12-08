# 分析框架来源说明

本目录不存放可执行代码，只记录项目里三个「分析增强」能力的借鉴来源与实现位置，方便后续追溯。

**共同原则**：只借鉴分析结构、指标口径与提示词组织方式，未复制上游代码或提示词文本，也不执行上游的 Python 脚本。

## 1. 技术面评分卡

- 上游：[chjm-ai/stock-daily-analysis-skill](https://github.com/chjm-ai/stock-daily-analysis-skill)（MIT）
- 借鉴：均线 / MACD / RSI / 乖离率 / 量能 → 分项打分 → 综合信号的结构
- 本项目实现：`server/indicators.mjs`
- 差异：指标全部由服务端用东财日 K 自行计算（Wilder RSI、EMA MACD、BIAS），不调用 akshare，也不调用上游的 LLM 管线

## 2. 多空对照

- 上游：[TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents)（Apache-2.0）
- 借鉴：多头研究员 / 空头研究员 / 风险经理的三角色分工，以及「先给倾向、正反各列论据、最后落到失效条件」的顺序
- 本项目实现：`server/skills/debate.mjs`
- 差异：提示词为本项目自行撰写，只用于「该不该买 / 能不能追」这类问题，不涉及上游的智能体编排与工具调用

## 3. 交易时段感知

- 上游：[ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis)（MIT）
- 借鉴：market phase（盘前 / 盘中 / 午休 / 收盘竞价 / 盘后 / 非交易日）的概念，以及把「数据是不是今天的」写进提示词的做法
- 本项目实现：`server/market-clock.mjs`
- 差异：时段表按 A股 / 港股 / 美股 / 日股 / 韩股常规交易时间自行维护，用 `Intl.DateTimeFormat` 取各市场时区当地时间；节假日与半日市未接交易日历，由日 K 最后一根的日期兜底

## 已归档的完整 Skill

- `skills/serenity-stock-choke/`：卡脖子选股框架（MIT，含上游 LICENSE）
- `skills/himself65-finance-skills/`：金融分析方法集（MIT，含上游 LICENSE）