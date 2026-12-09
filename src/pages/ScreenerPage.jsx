import { useEffect, useMemo, useState } from "react";
import {
  App,
  Button,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Select,
  Table,
  Tag,
  Tooltip
} from "antd";
import {
  FilterOutlined,
  ReloadOutlined,
  RobotOutlined,
  StarFilled,
  StarOutlined
} from "@ant-design/icons";
import { ChangeCell, NameCell } from "../components/Cells";
import { useAppNav } from "../lib/AppContext";
import {
  FUND_PERIODS,
  MARKET_CONFIG,
  MARKET_LIST,
  addFocusFund,
  fetchRank,
  formatMarketCap,
  formatPct,
  formatPrice,
  enrichStockRows,
  isNum,
  marketApi,
  toneOf,
  watchApi
} from "../lib/market";
import {
  SCREEN_PRESETS,
  applyFundFilters,
  applyStockFilters,
  humanFilterTags,
  parseScreenQuery,
  sortRows
} from "../lib/screener";

const EMPTY_FILTERS = {
  minPrice: null,
  maxPrice: null,
  minChange: null,
  maxChange: null,
  minPe: null,
  maxPe: null,
  minPb: null,
  maxPb: null,
  minTurnover: null,
  minVolumeRatio: null,
  minAmount: null,
  minMarketCap: null,
  maxMarketCap: null,
  minMainNetInflow: null,
  minNav: null,
  maxNav: null,
  minDayChange: null,
  maxDayChange: null
};

function compactFilters(filters) {
  return Object.fromEntries(
    Object.entries(filters || {}).filter(
      ([, value]) => value != null && value !== "" && Number.isFinite(Number(value))
    )
  );
}

async function loadStockUniverse(marketId, pages) {
  const tasks = [];
  for (let page = 1; page <= pages; page += 1) {
    tasks.push(fetchRank(marketId, "gainers", 100, page));
    tasks.push(fetchRank(marketId, "losers", 100, page));
  }
  const results = await Promise.allSettled(tasks);
  const seen = new Set();
  const list = [];
  results.forEach((result) => {
    if (result.status !== "fulfilled") return;
    (result.value?.list || []).forEach((row) => {
      const key = `${row.market ?? ""}:${String(row.code || "").toUpperCase()}`;
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push(row);
    });
  });
  const enriched = await enrichStockRows(list);
  return { list: enriched, scanned: enriched.length };
}

export default function ScreenerPage() {
  const { message } = App.useApp();
  const { openStock, openFund, bumpRefresh } = useAppNav();
  const [tab, setTab] = useState("stock");
  const [marketId, setMarketId] = useState("cn");
  const [scanSize, setScanSize] = useState(200);
  const [period, setPeriod] = useState("month");
  const [keyword, setKeyword] = useState("");
  const [filters, setFilters] = useState({ ...EMPTY_FILTERS });
  const [sort, setSort] = useState({ field: "change", order: "desc" });
  const [rows, setRows] = useState([]);
  const [scanned, setScanned] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [nlText, setNlText] = useState("");
  const [parsedTags, setParsedTags] = useState([]);
  const [added, setAdded] = useState(() => new Set());

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    const pages = Math.max(1, Math.round(scanSize / 100));
    const task =
      tab === "stock"
        ? loadStockUniverse(marketId, pages)
        : marketApi()
            .loadOpenFundRank(period, 50)
            .then((result) => ({ list: result?.list || [], scanned: result?.list?.length || 0 }));
    task
      .then((result) => {
        if (!alive) return;
        setRows(result.list);
        setScanned(result.scanned);
      })
      .catch((err) => {
        if (!alive) return;
        setRows([]);
        setScanned(0);
        setError(err?.message || "筛选数据加载失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tab, marketId, period, scanSize, version]);

  useEffect(() => {
    const api = watchApi();
    if (tab === "stock") {
      const cfg = MARKET_CONFIG[marketId];
      setAdded(
        new Set(
          api
            .getLocalWatchStocks()
            .filter((row) => Number(row.type) === Number(cfg.watchType))
            .map((row) => String(row.code).toUpperCase())
        )
      );
    } else {
      setAdded(new Set(api.getLocalFocusFunds().map((row) => String(row.code))));
    }
  }, [tab, marketId, version]);

  const activeFilters = useMemo(() => compactFilters(filters), [filters]);

  const filtered = useMemo(() => {
    const next =
      tab === "stock"
        ? applyStockFilters(rows, activeFilters, keyword)
        : applyFundFilters(rows, activeFilters, keyword);
    return sortRows(next, sort);
  }, [rows, activeFilters, keyword, sort, tab]);

  const applyPreset = (preset) => {
    setFilters({ ...EMPTY_FILTERS, ...preset.filters });
    setSort(preset.sort || sort);
    setParsedTags([preset.label]);
  };

  const applyNatural = (value) => {
    const parsed = parseScreenQuery(value);
    setMarketId(parsed.marketId);
    setFilters({ ...EMPTY_FILTERS, ...parsed.filters });
    setSort(parsed.sort);
    setParsedTags(parsed.tags);
    setNlText(value);
  };

  const addStock = async (row) => {
    try {
      const cfg = MARKET_CONFIG[marketId];
      await watchApi().addWatchStock(row.code, cfg.watchType, row.name);
      setAdded((prev) => new Set(prev).add(String(row.code).toUpperCase()));
      bumpRefresh?.();
      message.success(`已加入自选：${row.name || row.code}`);
    } catch (err) {
      message.error(err?.message || "加入自选失败");
    }
  };

  const addFund = async (row) => {
    try {
      await addFocusFund(row.code);
      setAdded((prev) => new Set(prev).add(String(row.code)));
      bumpRefresh?.();
      message.success(`已加入自选基金：${row.name || row.code}`);
    } catch (err) {
      message.error(err?.message || "加入自选失败");
    }
  };

  const stockColumns = [
    {
      title: "名称 / 代码",
      dataIndex: "name",
      width: 220,
      fixed: "left",
      render: (value, row) => <NameCell name={value} code={row.code} />
    },
    {
      title: "最新价",
      dataIndex: "price",
      align: "right",
      width: 100,
      render: (value) => <span className="num">{isNum(value) ? formatPrice(value) : "--"}</span>
    },
    {
      title: "涨跌幅",
      dataIndex: "change",
      align: "right",
      width: 100,
      render: (value) => <ChangeCell value={value} />
    },
    {
      title: "PE",
      dataIndex: "pe",
      align: "right",
      width: 76,
      render: (value) => <span className="num">{isNum(value) ? Number(value).toFixed(1) : "--"}</span>
    },
    {
      title: "PB",
      dataIndex: "pb",
      align: "right",
      width: 76,
      render: (value) => <span className="num">{isNum(value) ? Number(value).toFixed(2) : "--"}</span>
    },
    {
      title: "换手",
      dataIndex: "turnoverRate",
      align: "right",
      width: 82,
      render: (value) => <span className="num">{isNum(value) ? formatPct(value) : "--"}</span>
    },
    {
      title: "量比",
      dataIndex: "volumeRatio",
      align: "right",
      width: 76,
      render: (value) => <span className="num">{isNum(value) ? Number(value).toFixed(2) : "--"}</span>
    },
    {
      title: "成交额",
      dataIndex: "amount",
      align: "right",
      width: 100,
      render: (value) => <span className="num">{formatMarketCap(value)}</span>
    },
    {
      title: "总市值",
      dataIndex: "marketCap",
      align: "right",
      width: 100,
      render: (value) => <span className="num">{formatMarketCap(value)}</span>
    },
    {
      title: "年初至今",
      dataIndex: "ytdChange",
      align: "right",
      width: 96,
      render: (value) => <span className={`num ${toneOf(value)}`}>{formatPct(value)}</span>
    },
    {
      title: "操作",
      width: 84,
      align: "right",
      fixed: "right",
      render: (_, row) => {
        const isAdded = added.has(String(row.code).toUpperCase());
        return (
          <Tooltip title={isAdded ? "已在自选" : "加入自选"}>
            <Button
              size="small"
              type="text"
              className={`icon-action ${isAdded ? "is-added" : ""}`}
              icon={isAdded ? <StarFilled /> : <StarOutlined />}
              onClick={(event) => {
                event.stopPropagation();
                if (!isAdded) addStock(row);
              }}
            />
          </Tooltip>
        );
      }
    }
  ];

  const fundColumns = [
    {
      title: "基金",
      dataIndex: "name",
      width: 280,
      fixed: "left",
      render: (value, row) => <NameCell name={value} code={row.code} extra={row.date} />
    },
    {
      title: "单位净值",
      dataIndex: "nav",
      align: "right",
      width: 110,
      render: (value) => (
        <span className="num">{isNum(value) ? Number(value).toFixed(4) : "--"}</span>
      )
    },
    {
      title: "日涨幅",
      dataIndex: "dayChange",
      align: "right",
      width: 106,
      render: (value) => <ChangeCell value={value} />
    },
    {
      title: "区间涨幅",
      dataIndex: "change",
      align: "right",
      width: 110,
      render: (value) => <ChangeCell value={value} />
    },
    {
      title: "净值日期",
      dataIndex: "date",
      width: 110,
      render: (value) => (
        <span style={{ fontSize: 11.5, color: "var(--muted-2)" }}>{value || "--"}</span>
      )
    },
    {
      title: "操作",
      width: 90,
      align: "right",
      fixed: "right",
      render: (_, row) => {
        const isAdded = added.has(String(row.code));
        return (
          <div className="mini-actions">
            <Tooltip title={isAdded ? "已在自选" : "加入自选基金"}>
              <Button
                size="small"
                type="text"
                className={`icon-action ${isAdded ? "is-added" : ""}`}
                icon={isAdded ? <StarFilled /> : <StarOutlined />}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!isAdded) addFund(row);
                }}
              />
            </Tooltip>
            <Button
              size="small"
              type="text"
              className="icon-action"
              onClick={(event) => {
                event.stopPropagation();
                openFund(row.code, row.name);
              }}
            >
              详情
            </Button>
          </div>
        );
      }
    }
  ];

  return (
    <div className="page-wrap">
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            选股 / 选基筛选器
            <Tag>SCREENER</Tag>
          </h1>
          <div className="page-sub">
            <span>扫描样本 {scanned} 只</span>
            <span>命中 {filtered.length} 只</span>
            <span>条件在本地即时过滤</span>
          </div>
        </div>
        <div className="page-head-actions">
          <Segmented
            value={tab}
            onChange={(value) => {
              setTab(value);
              setFilters({ ...EMPTY_FILTERS });
              setParsedTags([]);
            }}
            options={[
              { label: "股票", value: "stock" },
              { label: "基金", value: "fund" }
            ]}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => setVersion((value) => value + 1)}
          >
            重新扫描
          </Button>
        </div>
      </div>

      <div className="panel-card screener-control">
        <div className="panel-toolbar">
          <div className="panel-toolbar-title">
            <RobotOutlined />
            自然语言条件
          </div>
          <div className="panel-toolbar-actions">
            <span className="panel-hint">
              例如：A股 低估值 近期放量 市值100亿以上
            </span>
          </div>
        </div>
        <div className="screener-nl">
          <Input.Search
            value={nlText}
            onChange={(event) => setNlText(event.target.value)}
            onSearch={applyNatural}
            enterButton="解析并筛选"
            placeholder="低估值、高股息、近期放量、涨幅大于2%、PE小于20..."
          />
          <div className="screener-presets">
            {SCREEN_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="watch-type-pill"
                onClick={() => applyPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {parsedTags.length ? (
            <div className="screener-tags">
              {parsedTags.map((tag) => (
                <Tag key={tag}>{tag}</Tag>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <div className="panel-card screener-control">
        <div className="panel-toolbar">
          <div className="panel-toolbar-title">
            <FilterOutlined />
            精细条件
          </div>
          <div className="panel-toolbar-actions">
            <Button
              size="small"
              type="text"
              onClick={() => {
                setFilters({ ...EMPTY_FILTERS });
                setKeyword("");
                setParsedTags([]);
              }}
            >
              清空
            </Button>
          </div>
        </div>
        <div className="screener-filters">
          {tab === "stock" ? (
            <>
              <label>
                市场
                <Select
                  value={marketId}
                  onChange={setMarketId}
                  options={MARKET_LIST.map((item) => ({
                    value: item.id,
                    label: `${item.label} ${item.short}`
                  }))}
                />
              </label>
              <label>
                单侧扫描
                <Select
                  value={scanSize}
                  onChange={setScanSize}
                  options={[
                    { value: 100, label: "100 只/侧" },
                    { value: 200, label: "200 只/侧" },
                    { value: 400, label: "400 只/侧" }
                  ]}
                />
              </label>
            </>
          ) : (
            <label>
              排行周期
              <Select
                value={period}
                onChange={setPeriod}
                options={FUND_PERIODS.map((item) => ({
                  value: item.id,
                  label: item.label
                }))}
              />
            </label>
          )}
          <label>
            关键词
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="代码 / 名称"
            />
          </label>
          <label>
            价格下限
            <InputNumber
              value={filters.minPrice}
              onChange={(value) => setFilters((prev) => ({ ...prev, minPrice: value }))}
              min={0}
            />
          </label>
          <label>
            价格上限
            <InputNumber
              value={filters.maxPrice}
              onChange={(value) => setFilters((prev) => ({ ...prev, maxPrice: value }))}
              min={0}
            />
          </label>
          <label>
            涨幅下限 %
            <InputNumber
              value={filters.minChange}
              onChange={(value) => setFilters((prev) => ({ ...prev, minChange: value }))}
            />
          </label>
          <label>
            涨幅上限 %
            <InputNumber
              value={filters.maxChange}
              onChange={(value) => setFilters((prev) => ({ ...prev, maxChange: value }))}
            />
          </label>
          {tab === "stock" ? (
            <>
              <label>
                PE 上限
                <InputNumber
                  value={filters.maxPe}
                  onChange={(value) => setFilters((prev) => ({ ...prev, maxPe: value }))}
                  min={0}
                />
              </label>
              <label>
                PB 上限
                <InputNumber
                  value={filters.maxPb}
                  onChange={(value) => setFilters((prev) => ({ ...prev, maxPb: value }))}
                  min={0}
                />
              </label>
              <label>
                换手下限 %
                <InputNumber
                  value={filters.minTurnover}
                  onChange={(value) => setFilters((prev) => ({ ...prev, minTurnover: value }))}
                  min={0}
                />
              </label>
              <label>
                量比下限
                <InputNumber
                  value={filters.minVolumeRatio}
                  onChange={(value) =>
                    setFilters((prev) => ({ ...prev, minVolumeRatio: value }))
                  }
                  min={0}
                />
              </label>
              <label>
                成交额下限 亿
                <InputNumber
                  value={
                    filters.minAmount == null ? null : Number(filters.minAmount) / 1e8
                  }
                  onChange={(value) =>
                    setFilters((prev) => ({
                      ...prev,
                      minAmount: value == null ? null : Number(value) * 1e8
                    }))
                  }
                  min={0}
                />
              </label>
              <label>
                市值下限 亿
                <InputNumber
                  value={
                    filters.minMarketCap == null
                      ? null
                      : Number(filters.minMarketCap) / 1e8
                  }
                  onChange={(value) =>
                    setFilters((prev) => ({
                      ...prev,
                      minMarketCap: value == null ? null : Number(value) * 1e8
                    }))
                  }
                  min={0}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                净值下限
                <InputNumber
                  value={filters.minNav}
                  onChange={(value) => setFilters((prev) => ({ ...prev, minNav: value }))}
                  min={0}
                />
              </label>
              <label>
                日涨幅下限 %
                <InputNumber
                  value={filters.minDayChange}
                  onChange={(value) => setFilters((prev) => ({ ...prev, minDayChange: value }))}
                />
              </label>
            </>
          )}
          <label>
            排序
            <Select
              value={`${sort.field}:${sort.order}`}
              onChange={(value) => {
                const [field, order] = value.split(":");
                setSort({ field, order });
              }}
              options={
                tab === "stock"
                  ? [
                      { value: "change:desc", label: "涨幅从高到低" },
                      { value: "change:asc", label: "跌幅从大到小" },
                      { value: "amount:desc", label: "成交额从高到低" },
                      { value: "marketCap:desc", label: "市值从高到低" },
                      { value: "pe:asc", label: "PE 从低到高" },
                      { value: "turnoverRate:desc", label: "换手率从高到低" },
                      { value: "volumeRatio:desc", label: "量比从高到低" }
                    ]
                  : [
                      { value: "change:desc", label: "区间涨幅从高到低" },
                      { value: "change:asc", label: "区间涨幅从低到高" },
                      { value: "dayChange:desc", label: "日涨幅从高到低" }
                    ]
              }
            />
          </label>
        </div>
        {humanFilterTags(activeFilters, sort).length ? (
          <div className="screener-tags screener-tags-bottom">
            {humanFilterTags(activeFilters, sort).map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
          </div>
        ) : null}
      </div>

      <div className="panel-card">
        <div className="panel-toolbar">
          <div className="panel-toolbar-title">
            <FilterOutlined />
            筛选结果
          </div>
          <div className="panel-toolbar-actions">
            <span className="panel-hint">
              点击行查看详情 · 星标加入自选
            </span>
          </div>
        </div>
        <Table
          className="app-table"
          rowKey={(row) => `${row.market ?? marketId}-${row.code}`}
          loading={loading}
          dataSource={filtered}
          columns={tab === "stock" ? stockColumns : fundColumns}
          scroll={{ x: tab === "stock" ? 1080 : 800 }}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          onRow={(row) => ({
            onClick: () =>
              tab === "stock"
                ? openStock(row, marketId)
                : openFund(row.code, row.name)
          })}
          locale={{
            emptyText: <Empty description={error || "没有符合条件的结果"} />
          }}
        />
      </div>
    </div>
  );
}
