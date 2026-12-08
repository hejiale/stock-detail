# himself65/finance-skills（适配版）

- 上游项目：[himself65/finance-skills](https://github.com/himself65/finance-skills)
- 上游 commit：`a085078`（2026-10-25，仓库最近更新 2026-11-04）
- License：MIT（Copyright (c) 2025 Alex Yang，见同目录 `LICENSE`）
- 本仓库运行时提示词：`server/skills/finance-methods.mjs`
- 前端入口：AI 面板 →「通用」Agent，按问题自动引用，不新增标签页

## 上游是个合集，不是一个 skill

上游按插件分组，共 5 组、20+ 个 skill：

| 分组 | skill | 本仓库是否采用 |
| --- | --- | --- |
| `market-analysis` | company-valuation、sepa-strategy、stock-liquidity、stock-correlation、etf-premium | ✅ 方法论改写为提示词 |
| `market-analysis` | earnings-preview、earnings-recap、estimate-analysis、saas-valuation-compression、options-payoff | ⏸ 暂不接入（依赖分析师一致预期 / 期权链数据，当前无数据源） |
| `data-providers` | yfinance-data、fintel-data、tradingview-reader、tradingview-mcp、hyperliquid-reader、hormuz-strait、finance-sentiment | ❌ 不接入（需要 Python、Fintel / Adanos API Key 或 MCP 服务） |
| `social-readers` | twitter / telegram / discord / linkedin / yc / opencli reader | ❌ 不接入（需要 opencli / tdl 采集器） |
| `startup-tools`、`skill-creator` | startup-analysis、skill-creator | ❌ 与行情工作台无关 |

## 为什么只接方法论

上游 skill 的运行前提是「用 shell 执行 `!` 包裹的 python 探测，再用 yfinance / Fintel / TradingView 取数」。本项目是 Vite 静态站 + 一个只调用大模型的 Node 接口：

- 浏览器和 Vercel Function 里没有 Python 运行时
- 没有 Fintel、Adanos、TradingView MCP 的密钥
- 把任意脚本暴露给浏览器或公开接口有安全风险

所以只保留可离线运行的分析框架，数据仍然走页面行情、本地自选和用户提供的信息，缺失就标注缺失。

## 实际接入的五套方法

| 方法 | 上游来源 | 命中关键词示例 |
| --- | --- | --- |
| 估值三角验证（DCF + 相对 + SOTP） | `company-valuation` | 估值、贵不贵、合理价、目标价、DCF、PE/PB、市值 |
| 趋势与买点（SEPA） | `sepa-strategy` | 趋势、买点、突破、VCP、均线、止损、仓位、阶段 |
| 流动性体检 | `stock-liquidity` | 流动性、成交额、换手、冲击成本、滑点 |
| 相关性与集中度 | `stock-correlation` | 相关性、分散、集中度、同涨同跌、对冲 |
| ETF 折溢价 | `etf-premium` | ETF、LOF、IOPV、折溢价、套利 |

实现细节：

- `buildFinanceMethodsPrompt(text)` 先用正则判断用户这轮问题涉及哪套方法，最多命中 2 套，总长度截断到 3200 字符，避免系统提示词失控
- 只在「通用」Agent 里注入，「自选分析」和「卡脖子」保持各自提示词不变
- 注入时会声明来源与 MIT License，并要求缺数据时明确标注

## 与上游的差异

- 不执行任何 Python / shell，不做数据抓取，不调用外部 API
- 所有数值（价格、均线、成交额、IOPV、EPS）都必须来自页面或用户提供；拿不到就写「缺失/需验证」
- 输出压缩成纯文本 +「·」列点，控制在 700 字以内，去除上游的表格、图表和交互式损益图
- SEPA 只给阶段判断、条件清单和仓位框架值，不输出买卖指令

## 上游许可

上游为 MIT License，允许修改与再分发。本目录保留原始 `LICENSE` 文件；本仓库对提示词的改写同样以 MIT 发布。上游数据源（Yahoo Finance、Fintel、TradingView、Hyperliquid、Adanos）各自的授权与限制需单独确认，本项目未使用。

## 风险提示

- 方法论文本来自公开研究框架，不保证适用于 A 股的涨跌停、T+1、注册制等制度细节。
- 缺少实时数据时，估值和趋势判断的置信度会显著下降，输出中已要求标注。
- 分析结果仅供参考，不构成投资建议。