# 西方财富 · 行情工作台

React 18 + Ant Design 5 重写的行情桌面端。左侧为分组菜单（自选、全球股市、基金、债券、贵金属、原油、美联储、虚拟币），右侧为可排序、分页、富字段的行情表格，并内置直连大模型的 AI 投研助手。

## 开发

```bash
npm install
npm run dev
# http://127.0.0.1:5173
```

## 构建与本地服务

```bash
npm run build     # 产物输出到 dist/
node serve.mjs    # 自动服务 dist/，http://127.0.0.1:8787
```

## 功能

- **自选**：自选个股（A股/美股/港股/日股/韩股切换）、自选基金；本机 localStorage 保存。
- **全球股市**：A股、美股、港股、日股、韩股涨跌榜；涨幅/跌幅切换、分页、分时缩略图、一键加自选、点击行打开个股详情。
- **个股详情抽屉**：分时/近1月/近3月/近半年/近1年/今年走势、盘口数据、阶段表现、财务报告、十大股东、公司资料。
- **市场全景**：指数卡片、涨跌分布、行业/地域板块、板块成分股（A股/美股/港股/日股/韩股）。
- **基金**：开放式基金涨幅榜；基金详情（净值走势、阶段涨幅、持仓、历史净值）；自选基金增删与搜索。
- **债券**：国债/地方债/企业债/可转债，可转债展示正股、转股价、溢价率等扩展字段。
- **贵金属 / 原油 / 美联储 / 虚拟币**：分类行情、利率曲线、EFFR 历史、币安现货与 K 线详情。
- **移动端**：桌面为固定侧栏，窄屏自动切换为抽屉菜单，表格可横向滚动。
- **今日驾驶舱**：全球指数、自选涨跌、市场温度、宏观快照、商品与财经日历一屏总览。
- **研究工具**：选股 / 选基筛选器、股票与基金归一化对比、定投回测与复利 / 费用 / 可转债 / 再平衡计算器、市场情绪、宏观面板、新闻公告与日历。
- **AI 投研助手**：右侧可拖拽悬浮球，直连大模型；不设 Agent 标签，按问题自动路由到通用 / 自选分析 / 卡脖子；问个股走势或基金净值时先在服务端取数再分析；支持技术面评分卡、多空对照与交易时段感知；回复支持流式输出与打字机效果。

## AI 投研助手

### Agent 自动路由

界面上只有一个输入框，不再让用户手选 Agent。后端按「这一句话 + 当前页面 + 是否已定位标的」路由：

| Agent | 命中条件 | 能力 | 数据 |
| --- | --- | --- | --- |
| 卡脖子选股 | 卡脖子 / 供应链 / 产业链 / 瓶颈 / 国产替代 / 断供 / 六步法 | Serenity 供应链瓶颈六步法、候选标的、多空信号、风险清单 | 当前页面 + 公开产业常识；缺失数据会标注 |
| 自选分析 | 自选 / 持仓 / 仓位 / 组合 / 重仓；或自选页且未指定标的 | 市场 / 行业集中度、波动风险、基金重叠、配置建议 | 浏览器 localStorage 中的自选股 / 自选基金 + 行情快照 |
| 通用 | 其余问题 | 行情解读、基金、资产配置、估值与买点 | 当前页面 + 服务端取到的行情 / 净值 |

- 路由实现在 `server/agents/router.mjs`；命中关键词后由 `server/agents/index.mjs` 组装对应提示词。
- 已经定位到具体个股 / 基金时（例如问题里有代码，或打开着详情弹窗），不会再路由到自选分析。
- 自选代码和行情快照会随问题发送给模型；不经过 OpenCode，后端直连模型接口。
- AI 回复为前端打字机效果；欢迎语和错误提示直接显示；气泡上方标注本次由哪个 Agent 回答（`AI 助手` / `自选分析` / `卡脖子选股`）。

### 内置分析方法（通用 / 自选分析）

改编自 [himself65/finance-skills](https://github.com/himself65/finance-skills)（MIT），只取方法论，不执行上游 Python 脚本：

| 方法 | 上游 skill | 命中示例 |
| --- | --- | --- |
| 估值三角验证（DCF + 相对 + SOTP，含 WACC×g 敏感性与三情景） | company-valuation | 「这票贵不贵」「帮我估个值」「目标价多少」 |
| 趋势与买点（SEPA 四阶段 + 8 条趋势模板 + VCP + 仓位框架） | sepa-strategy | 「现在是不是买点」「趋势怎么样」「该减仓吗」 |
| 流动性体检（成交额 / 换手 / 价差 / Amihud） | stock-liquidity | 「这票进得去出得来吗」 |
| 相关性与集中度 | stock-correlation | 「自选是不是太集中」 |
| ETF 折溢价（IOPV / 跨境溢价） | etf-premium | 「ETF 溢价能买吗」 |

- 实现：`server/skills/finance-methods.mjs`，按用户这轮问题正则命中，最多注入 2 套方法，总长度截断 3200 字符。
- 通用 Agent 和自选分析 Agent 都会按需引用；卡脖子 Agent 只用供应链框架。
- 来源、采用与排除清单见 `skills/himself65-finance-skills/README.md`。

### 分析增强（三个框架）

| 能力 | 借鉴来源 | 触发 | 实现 |
| --- | --- | --- | --- |
| 技术面评分卡 | [chjm-ai/stock-daily-analysis-skill](https://github.com/chjm-ai/stock-daily-analysis-skill)（MIT） | 技术面 / MACD / RSI / 均线 / 指标 / 评分 / 金叉 / 超买 | `server/indicators.mjs`：用真实日 K 算 MA5/10/20/60、MACD、RSI6/14、BIAS6/20、量比，按 30/25/20/15/10 分项打分 → 综合信号（强势 / 偏强 / 中性 / 偏弱 / 弱势） |
| 多空对照 | [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents)（Apache-2.0） | 该不该买 / 能不能追 / 看多还是看空 / 加仓减仓 / 风险大不大 | `server/skills/debate.mjs`：要求模型先给倾向，再分别列多头、空头论据（必须引用数据），最后给风险经理的失效条件与可验证观察项 |
| 交易时段感知 | [ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis)（MIT） | 每次问答自动注入 | `server/market-clock.mjs`：按交易所时区判断盘前 / 集合竞价 / 交易中 / 午休 / 盘后 / 周末，并结合日 K 最后一根的日期提示「这不是今天的行情」 |

- 三项都只借鉴分析结构与指标口径，**未复制上游代码或提示词**，也不执行任何 Python；上游均为 MIT / Apache-2.0。
- 成交量、价格、净值全部来自服务端已拉取的真实数据；指标样本不足 30 根时会直接说明「无法计算」。
- 技术面评分卡会把日 K 窗口拉到 120 根（够算 MA60），但提示词里只列最近 22 根明细，避免上下文膨胀。

### 实时走势数据（服务端拉取）

问某只股票的走势时，由 Node 先取数、再交给模型分析，模型不需要（也不能）猜价格：

```text
用户提问 / 打开个股详情
        ↓
识别标的（前端传入 holding，或从问题里解析代码 / 名称）
        ↓
服务端拉日 K：东财 → 腾讯（A股/港股）/ 新浪（美股）
        ↓
压缩成「区间统计 + 均线 + 逐日 OHLCV」纯文本，约 1.4k 字符
        ↓
注入系统提示词 → 模型只基于这批数字做走势分析
```

- 实现：`server/market-data.mjs`；入口仍是 `POST /api/ai/chat`，新增可选字段 `stock: { code, name, market }`。
- 触发条件：问题含「走势 / 行情 / 涨跌 / 趋势 / 均线 / 买点 / 回调 / 最近 / 贵不贵 / 估值」等意图，且能定位到具体标的；只在趋势类或估值类问题下取数，闲聊不额外请求。
- 时间窗口：默认近 1 个月（22 个交易日）；问题里提到「一周 / 半个月 / 三个月 / 半年」会按 10 / 15 / 66 / 120 根日 K 拉取。
- 标的识别：优先用前端传上来的当前个股（打开详情抽屉即自动关联），其次 `600519`、`AAPL`、`00700` 这类代码，最后才按中文名称搜索（自动过滤基金 / 债券 / 指数 / 行业板块）。
- 数据来源：东方财富 push2his 日 K（前复权）为主，A股 / 港股失败回退腾讯，美股回退新浪；单标的缓存 60 秒，东财连续失败会熔断 3 分钟再重试。
- 兜底：全部数据源都失败时，会明确告诉模型「本轮没有行情数据」，由模型如实说明并提示刷新，不会编造价格。
- 前端：回复气泡上方显示行情标签（`600519 · 22 日 +5.3%`）。

### 基金净值走势（服务端拉取）

基金没有盘中分时和成交量，单独走一条净值链路：

```text
用户提问 / 打开基金详情弹窗
        ↓
识别基金：前端传入 fund，或问题里的 6 位代码 / 基金名称
        ↓
拉东财数据中心概况（类型、阶段涨幅、夏普排名）+ lsjz 历史净值（按页取）
        ↓
压缩成「区间统计 + 净值均线 + 阶段涨幅 + 沪深300 超额 + 逐期净值」
        ↓
注入系统提示词 → 模型按净值口径分析，不套用股票的量价逻辑
```

- 实现：`server/fund-data.mjs`；同一个 `POST /api/ai/chat`，新增可选字段 `fund: { code, name }`。
- 触发条件：打开基金详情弹窗（自动关联），或问题里出现「基金 / 净值 / 定投 / ETF / LOF / 申购」等词并问走势；`15x / 16x / 18x / 50x / 51x / 58x / 519` 开头的 6 位代码会直接按基金处理（避免把场内 LOF 当股票）。
- 时间窗口：默认近 1 个月，日更基金取 22 个净值点；「一周 / 半个月 / 三个月 / 半年」按 10 / 15 / 66 / 100 点。
- 口径处理：定开基金、部分 QDII 是周更净值，会自动识别披露间隔（改写为「较上期」、按 52 期年化波动、区间按日历天数截取），不会把 6 个净值点说成「6 个交易日」。
- 基准：权益类基金自动对比同期沪深300；债基 / 货币 / 海外基金跳过基准，避免误导。
- 兜底：拿不到净值时告诉模型「本次没有数据」，不编造净值与涨跌。
- 前端：行情标签显示为 `基金 161725 · 22 日 +6.94%`（周更产品显示「6 期」）。

### 配置

本地配置文件（已在 `.gitignore` 中忽略）：

```text
server/ai-chat.config.local.json
```

可用环境变量覆盖：

```text
AI_CHAT_BASE_URL
AI_CHAT_API_KEY
AI_CHAT_MODEL
AI_CHAT_MODEL_NAME
AI_CHAT_MAX_TOKENS
AI_CHAT_TIMEOUT_MS
AI_CHAT_CONFIG
```

### Vercel 部署

- `api/` 目录是 Vercel Functions：`api/ai/chat.js`、`api/ai/model.js`、`api/market-proxy.js`、`api/fund-holdings.js`。
- Vercel 项目需要设置 `AI_CHAT_API_KEY`（以及可选的 `AI_CHAT_BASE_URL`、`AI_CHAT_MODEL`、`AI_CHAT_MODEL_NAME`、`AI_CHAT_TIMEOUT_MS`）。
- 修改环境变量后必须重新部署。
- 本地密钥文件 `server/ai-chat.config.local.json` 不会上传到 Vercel，线上通过环境变量读取。

---

## Agent Skills / 股票量化工具索引

> Star 数为 2026-12-07 通过 GitHub API 获取，只能作为社区热度参考，不等于真实使用量或生产可用性。接入前请检查 License、数据源授权、依赖、权限和脚本安全性。

### A. 可安装的股票 / 金融 Agent Skills

| 项目 | Stars | 定位 |
| --- | ---: | --- |
| [himself65/finance-skills](https://github.com/himself65/finance-skills) | 3.7k | 金融分析 Skill 合集，偏通用金融 / 全球市场（**本项目已接入方法论**：估值 / SEPA / 流动性 / 相关性 / ETF 溢价） |
| [BitSoulTech/BitSoulStockSkill](https://github.com/BitSoulTech/BitSoulStockSkill) | 585 | A 股全能 Skill：免费历史数据、100+ 因子、回测、选股与买卖判断 |
| [fadewalk/serenity-stock-choke](https://github.com/fadewalk/serenity-stock-choke) | 537 | A股 / 港股 / 美股“卡脖子”供应链选股 Skill（**本项目已接入**） |
| [lzwme/finance-quant-skills](https://github.com/lzwme/finance-quant-skills) | 519 | A 股量化交易 Agent Skills 集合（数据、回测、策略文档） |
| [shouldnotappearcalm/a-share-skill](https://github.com/shouldnotappearcalm/a-share-skill) | 263 | A 股数据、量化选股、技术指标、模拟交易 |
| [chjm-ai/stock-daily-analysis-skill](https://github.com/chjm-ai/stock-daily-analysis-skill) | 247 | LLM 每日股票分析，适配 OpenClaw |
| [pseudo-longinus/quant-buddy-skills](https://github.com/pseudo-longinus/quant-buddy-skills) | 207 | A股/港股/美股/期货/宏观/ETF 量化分析 Skill |
| [liusai0820/Stock-Analysis-Skill](https://github.com/liusai0820/Stock-Analysis-Skill) | 149 | Claude 扮演股票分析师，Python 取数 + 技术/消息面 |
| [xiongcp/stock-skill](https://github.com/xiongcp/stock-skill) | 125 | K 线结构、三重障碍风控，A/HK/US |
| [DAnonyvinciT/akshare-stock-skill](https://github.com/DAnonyvinciT/akshare-stock-skill) | 63 | 用 AKShare 分析 A 股数据的 Skill |

Skill 清单（不是单个可运行 Skill）：

- [RKiding/Awesome-finance-skills](https://github.com/RKiding/Awesome-finance-skills)（3.2k）
- [Serennity007/awesome-stock-quant-skills](https://github.com/Serennity007/awesome-stock-quant-skills)（51）

### B. AI 股票分析 / 多智能体系统

| 项目 | Stars | 定位 |
| --- | ---: | --- |
| [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents) | 125.7k | 多智能体金融研究框架 |
| [ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis) | 76.5k | LLM 驱动的多市场股票分析系统 |
| [OpenBB-finance/OpenBB](https://github.com/OpenBB-finance/OpenBB) | 76.1k | 面向分析师 / 量化 / AI Agent 的金融数据平台 |
| [virattt/ai-hedge-fund](https://github.com/virattt/ai-hedge-fund) | 65.0k | AI 对冲基金团队模拟，偏研究与演示 |
| [microsoft/qlib](https://github.com/microsoft/qlib) | 50.9k | AI 量化投研平台：因子、模型、回测 |
| [vnpy/vnpy](https://github.com/vnpy/vnpy) | 46.7k | 国内常用开源量化交易框架 |
| [HKUDS/Vibe-Trading](https://github.com/HKUDS/Vibe-Trading) | 39.8k | 个人交易 Agent |
| [hsliuping/TradingAgents-CN](https://github.com/hsliuping/TradingAgents-CN) | 33.2k | TradingAgents 中文增强版，A 股场景 |
| [nautechsystems/nautilus_trader](https://github.com/nautechsystems/nautilus_trader) | 32.1k | Rust 高性能事件驱动交易引擎 |
| [AI4Finance-Foundation/FinGPT](https://github.com/AI4Finance-Foundation/FinGPT) | 21.8k | 开源金融大模型 |
| [AI4Finance-Foundation/FinRL](https://github.com/AI4Finance-Foundation/FinRL) | 17.3k | 金融强化学习 |
| [microsoft/RD-Agent](https://github.com/microsoft/RD-Agent) | 15.7k | LLM 驱动的量化研究 Agent |
| [AI4Finance-Foundation/FinRobot](https://github.com/AI4Finance-Foundation/FinRobot) | 8.5k | 金融 AI Agent 平台 |

### C. 开源量化框架

| 项目 | Stars | 适合场景 |
| --- | ---: | --- |
| [freqtrade/freqtrade](https://github.com/freqtrade/freqtrade) | 57.6k | 加密货币，不是股票 |
| [microsoft/qlib](https://github.com/microsoft/qlib) | 50.9k | AI 因子研究 + 回测 |
| [vnpy/vnpy](https://github.com/vnpy/vnpy) | 46.7k | 国内期货 / 股票 / 实盘 |
| [nautechsystems/nautilus_trader](https://github.com/nautechsystems/nautilus_trader) | 32.1k | 高性能生产级交易引擎 |
| [mementum/backtrader](https://github.com/mementum/backtrader) | 23.9k | 经典 Python 回测 |
| [QuantConnect/Lean](https://github.com/QuantConnect/Lean) | 22.9k | 国际化算法交易引擎 |
| [quantopian/zipline](https://github.com/quantopian/zipline) | 20.3k | 经典回测框架 |
| [polakowo/vectorbt](https://github.com/polakowo/vectorbt) | 10.1k | 向量化快速回测 |
| [kernc/backtesting.py](https://github.com/kernc/backtesting.py) | 9.4k | 轻量回测 |
| [ricequant/rqalpha](https://github.com/ricequant/rqalpha) | 6.9k | 国内多品种回测 |
| [wondertrader/wondertrader](https://github.com/wondertrader/wondertrader) | 6.5k | C++ 一站式量化框架 |

### D. 数据 / 指标 / MCP

| 项目 | Stars | 说明 |
| --- | ---: | --- |
| [ranaroussi/yfinance](https://github.com/ranaroussi/yfinance) | 26.1k | 全球行情数据，最常用 |
| [akfamily/akshare](https://github.com/akfamily/akshare) | 23.6k | A 股 / 国内财经数据 |
| [waditu/tushare](https://github.com/waditu/tushare) | 15.5k | A 股历史数据，Pro 版有积分/权限 |
| [TA-Lib/ta-lib-python](https://github.com/TA-Lib/ta-lib-python) | 12.5k | 技术指标计算 |
| [financial-datasets/mcp-server](https://github.com/financial-datasets/mcp-server) | 2.3k | 美股基本面 / 行情 MCP |
| [wshobson/maverick-mcp](https://github.com/wshobson/maverick-mcp) | 739 | Yahoo Finance + 技术分析 + 组合 + 回测 MCP |
| [xang1234/stock-screener](https://github.com/xang1234/stock-screener) | 437 | 多市场选股器 |
| [zwldarren/akshare-one-mcp](https://github.com/zwldarren/akshare-one-mcp) | 247 | AKShare A 股数据 MCP |

### E. 商业平台

实际使用面可能大于开源项目，但没有公开活跃用户数，无法严谨排名：

- 国内零售：通达信、同花顺（问财 / iFinD）、东方财富 Choice
- 国内量化平台：聚宽 JoinQuant、米筐 RiceQuant、掘金量化、BigQuant、优矿
- 券商量化终端：迅投 QMT、恒生 PTrade
- 全球：TradingView、MetaTrader 5、QuantConnect

### F. 本项目的接入选择

判断标准只有三条：**能改写成提示词 / 指标计算（不跑上游脚本）**、**License 明确（MIT / Apache-2.0）**、**不引入新的商业 API Key**。

#### 已接入

| 项目 | 许可 | 用到的部分 | 实现位置 |
| --- | --- | --- | --- |
| [fadewalk/serenity-stock-choke](https://github.com/fadewalk/serenity-stock-choke) | MIT | 卡脖子六步法提示词 | `server/skills/chokepoint.mjs` |
| [himself65/finance-skills](https://github.com/himself65/finance-skills) | MIT | 估值三角验证 / SEPA / 流动性 / 相关性 / ETF 折溢价 | `server/skills/finance-methods.mjs` |
| [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents) | Apache-2.0 | 多空研究员 + 风险经理的角色结构 | `server/skills/debate.mjs` |
| [ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis) | MIT | 市场阶段（盘前/盘中/午休/盘后）+ 数据新鲜度约束 | `server/market-clock.mjs` |
| [chjm-ai/stock-daily-analysis-skill](https://github.com/chjm-ai/stock-daily-analysis-skill) | MIT | 均线 / MACD / RSI / 乖离 / 量能 → 信号评分卡 | `server/indicators.mjs` |

以上都只借鉴分析结构与指标口径，未复制上游代码或提示词文本。

#### 只借鉴、不搬代码

| 项目 | 原因 |
| --- | --- |
| [xiongcp/stock-skill](https://github.com/xiongcp/stock-skill)（Apache-2.0） | K 线结构分析必须跑 Python 3.12 脚本，回答只引用脚本输出；且与已接入的 SEPA 方法重叠较高 |
| [shouldnotappearcalm/a-share-skill](https://github.com/shouldnotappearcalm/a-share-skill)（MIT） | 本质是 akshare 取数脚本集合，与现有东财数据链路重复 |

#### 不接入

| 项目 | 卡点 |
| --- | --- |
| `pseudo-longinus/quant-buddy-skills` | 需要 quant-buddy API Key 与官方 API |
| `BitSoulTech/BitSoulStockSkill` | Python + 厂商 Token + 完整回测框架，需独立服务 |
| `lzwme/finance-quant-skills`、`liusai0820/Stock-Analysis-Skill` | 仓库无明确 License，不能复制进本项目 |
| `akshare` / `tushare` / `yfinance` / `akshare-stock-skill` | Python 数据源，与现有东财链路重复 |
| `financial-datasets/mcp-server`、`maverick-mcp`、`akshare-one-mcp`、`stock-screener` | MCP 服务，本项目没有 MCP 客户端 |
| `TradingAgents-CN` | License 非标准（NOASSERTION），且是 100MB+ 的 Python 系统 |
| `OpenBB` | 数据平台级体量，不适合嵌入静态站 + Serverless |
| `qlib` / `FinRL` / `FinGPT` / `RD-Agent` / `FinRobot` / `vnpy` / `nautilus_trader` / `ai-hedge-fund` / `Vibe-Trading` | 训练、回测或交易引擎，运行形态与本项目不匹配 |
| C 组全部量化框架 | 回测引擎，不属于「页面内分析助手」范畴 |

---

## 目录

```text
api/                       Vercel Functions（AI、行情代理、基金持仓）
server/
  ai-chat.mjs              HTTP 层：校验请求、调模型、返回结果
  data-context.mjs         取数编排：判断走个股日 K 还是基金净值
  market-data.mjs          个股日 K：东财 → 腾讯 / 新浪
  fund-data.mjs            基金净值：东财数据中心 + lsjz + 沪深300 基准
  indicators.mjs           技术面指标与评分卡（MA/MACD/RSI/BIAS/量比）
  market-clock.mjs         交易时段判断（盘前/盘中/午休/盘后/周末）
  text-utils.mjs           服务端通用文本工具
  agents/
    index.mjs              Agent 注册表与系统提示词组装
    router.mjs             关键词路由（卡脖子 / 自选 / 通用）
    general.mjs            通用投研助手
    watchlist.mjs          自选分析（含自选数据格式化）
    chokepoint.mjs         卡脖子选股（引用 skills 提示词）
  skills/
    chokepoint.mjs         Serenity 卡脖子框架提示词
    finance-methods.mjs    估值 / SEPA / 流动性 / 相关性 / ETF 方法论
    debate.mjs             多空对照模式
skills/                    已接入的 Agent Skill 存档（Serenity、finance-skills、分析框架）
src/
  main.jsx                 入口、AntD 暗色主题
  App.jsx                  布局、侧栏菜单、页头搜索、全局弹层
  components/              表格单元格、图表、详情抽屉、AI 助手
  pages/                   各业务页面
  lib/market.js            行情/自选接口适配与格式化
  lib/aiChat.js            Agent 展示名、自选意图正则、欢迎语
  lib/watchlistContext.js  本地自选数据采集
api.js                     原行情接口（东方财富/新浪/腾讯/币安）
watchlist-api.js           原自选接口（本地存储）
legacy.html + js/ + tabs/  旧版页面，保留作参考，不参与构建
```

行情数据来自东方财富、新浪财经、腾讯财经、纽约联储、币安等公开接口；AI 分析由大模型生成。所有内容仅供研究参考，不构成投资建议。