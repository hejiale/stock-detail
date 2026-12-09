import { useMemo, useState } from "react";
import {
  App,
  Button,
  Empty,
  Input,
  Segmented,
  Select,
  Table,
  Tag
} from "antd";
import {
  CloseOutlined,
  PlusOutlined,
  ReloadOutlined,
  SwapOutlined
} from "@ant-design/icons";
import MultiLineChart from "../components/MultiLineChart";
import {
  MARKET_CONFIG,
  MARKET_LIST,
  formatPct,
  marketApi,
  searchFunds,
  searchStocks,
  toneOf
} from "../lib/market";

const COLORS = ["#4c9dff", "#f5b83d", "#22c77a", "#f472b6", "#a78bfa", "#fb923c"];
const PERIODS = [
  { label: "近1月", value: 31 },
  { label: "近3月", value: 93 },
  { label: "近半年", value: 186 },
  { label: "近1年", value: 372 }
];

function dateDaysAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - Number(days));
  return date.toISOString().slice(0, 10);
}

function maxDrawdown(points) {
  let peak = -Infinity;
  let worst = 0;
  points.forEach((point) => {
    const value = Number(point.value);
    if (!Number.isFinite(value)) return;
    peak = Math.max(peak, value);
    if (peak > 0) worst = Math.min(worst, (value - peak) / peak);
  });
  return worst * 100;
}

function volatility(points) {
  const values = points.map((point) => Number(point.value)).filter(Number.isFinite);
  const returns = [];
  for (let index = 1; index < values.length; index += 1) {
    if (values[index - 1] > 0) {
      returns.push(values[index] / values[index - 1] - 1);
    }
  }
  if (returns.length < 2) return null;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

export default function ComparePage() {
  const { message } = App.useApp();
  const [tab, setTab] = useState("stock");
  const [marketId, setMarketId] = useState("cn");
  const [keyword, setKeyword] = useState("");
  const [periodDays, setPeriodDays] = useState(93);
  const [items, setItems] = useState([]);
  const [datasets, setDatasets] = useState({});
  const [loading, setLoading] = useState(false);

  const addItem = async () => {
    const kw = String(keyword || "").trim();
    if (!kw) return;
    if (items.length >= 4) {
      message.warning("最多同时对比 4 个标的");
      return;
    }
    try {
      let item = null;
      if (tab === "stock") {
        const results = await searchStocks(kw, marketId).catch(() => []);
        const first = results[0];
        if (first) {
          item = {
            kind: "stock",
            code: first.code,
            name: first.name,
            market: first.market ?? MARKET_CONFIG[marketId].marketCode
          };
        }
      } else {
        const results = await searchFunds(kw).catch(() => []);
        const first = results[0];
        if (first) item = { kind: "fund", code: first.code, name: first.name };
      }
      if (!item) {
        message.warning("没有找到匹配的标的");
        return;
      }
      if (items.some((row) => row.kind === item.kind && row.code === item.code)) {
        message.info("这个标的已经在对比列表里");
        return;
      }
      setItems((prev) => [...prev, item]);
      setKeyword("");
    } catch (err) {
      message.error(err?.message || "搜索失败");
    }
  };

  const removeItem = (item) => {
    setItems((prev) =>
      prev.filter((row) => !(row.kind === item.kind && row.code === item.code))
    );
  };

  const loadAll = async () => {
    if (!items.length) return;
    setLoading(true);
    const entries = await Promise.all(
      items.map(async (item) => {
        try {
          if (item.kind === "stock") {
            const result = await marketApi().loadDailyKlines({
              code: item.code,
              name: item.name,
              market: item.market
            });
            const points = (result?.klines || []).map((row) => ({
              label: row.date,
              value: row.close
            }));
            return [item.code, { item, points, source: "日 K" }];
          }
          const result = await marketApi().loadFundDetail(item.code);
          const points = (result?.chart || result?.history || [])
            .slice()
            .sort((a, b) => String(a.date).localeCompare(String(b.date)))
            .map((row) => ({ label: row.date, value: row.nav }));
          return [item.code, { item, points, source: "基金净值" }];
        } catch (err) {
          return [item.code, { item, points: [], error: err?.message || "加载失败" }];
        }
      })
    );
    setDatasets(Object.fromEntries(entries));
    setLoading(false);
  };

  const series = useMemo(() => {
    const start = dateDaysAgo(periodDays);
    return items
      .map((item, index) => {
        const data = datasets[item.code];
        const points = (data?.points || []).filter(
          (point) => String(point.label) >= start
        );
        return {
          name: item.name || item.code,
          color: COLORS[index % COLORS.length],
          points
        };
      })
      .filter((item) => item.points.length);
  }, [items, datasets, periodDays]);

  const metrics = useMemo(
    () =>
      series.map((row) => {
        const points = row.points;
        const first = Number(points[0]?.value);
        const last = Number(points[points.length - 1]?.value);
        return {
          key: row.name,
          name: row.name,
          color: row.color,
          first,
          last,
          returnPct: first > 0 ? ((last - first) / first) * 100 : null,
          drawdown: maxDrawdown(points),
          volatility: volatility(points),
          points: points.length,
          start: points[0]?.label,
          end: points[points.length - 1]?.label
        };
      }),
    [series]
  );

  const tableColumns = [
    {
      title: "标的",
      dataIndex: "name",
      render: (value, row) => (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              width: 9,
              height: 9,
              borderRadius: 99,
              background: row.color,
              display: "inline-block"
            }}
          />
          {value}
        </span>
      )
    },
    {
      title: "区间收益",
      dataIndex: "returnPct",
      align: "right",
      render: (value) => <span className={toneOf(value)}>{formatPct(value)}</span>
    },
    {
      title: "最大回撤",
      dataIndex: "drawdown",
      align: "right",
      render: (value) => <span className="down">{formatPct(value)}</span>
    },
    {
      title: "年化波动",
      dataIndex: "volatility",
      align: "right",
      render: (value) => <span className="num">{formatPct(value)}</span>
    },
    {
      title: "区间",
      render: (_, row) => (
        <span style={{ fontSize: 11.5, color: "var(--muted-2)" }}>
          {row.start} → {row.end}
        </span>
      )
    }
  ];

  return (
    <div className="page-wrap">
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            对比工具
            <Tag>COMPARE</Tag>
          </h1>
          <div className="page-sub">
            <span>最多 4 个标的</span>
            <span>归一化起点 = 100</span>
            <span>股票按日 K，基金按净值</span>
          </div>
        </div>
        <div className="page-head-actions">
          <Segmented
            value={tab}
            onChange={(value) => {
              setTab(value);
              setItems([]);
              setDatasets({});
            }}
            options={[
              { label: "股票", value: "stock" },
              { label: "基金", value: "fund" }
            ]}
          />
          <Segmented
            value={periodDays}
            onChange={setPeriodDays}
            options={PERIODS.map((item) => ({
              label: item.label,
              value: item.value
            }))}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={loadAll}
            disabled={!items.length}
          >
            计算
          </Button>
        </div>
      </div>

      <div className="panel-card compare-control">
        <div className="compare-add">
          {tab === "stock" ? (
            <Select
              value={marketId}
              onChange={setMarketId}
              style={{ width: 120 }}
              options={MARKET_LIST.map((item) => ({
                value: item.id,
                label: `${item.label} ${item.short}`
              }))}
            />
          ) : null}
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onPressEnter={addItem}
            placeholder={tab === "stock" ? "输入股票代码或名称" : "输入基金代码或名称"}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={addItem}>
            添加
          </Button>
        </div>
        <div className="compare-chips">
          {items.map((item) => (
            <span className="compare-chip" key={`${item.kind}-${item.code}`}>
              <b>{item.name || item.code}</b>
              <em>{item.code}</em>
              <button type="button" onClick={() => removeItem(item)} aria-label="移除">
                <CloseOutlined />
              </button>
            </span>
          ))}
          {!items.length ? (
            <span className="panel-hint">
              先添加 2-4 个标的，再点右上角“计算”
            </span>
          ) : null}
        </div>
      </div>

      <div className="panel-card compare-chart-card">
        <div className="panel-toolbar">
          <div className="panel-toolbar-title">
            <SwapOutlined />
            归一化走势
          </div>
          <div className="compare-legend">
            {series.map((row) => (
              <span key={row.name}>
                <i style={{ background: row.color }} />
                {row.name}
              </span>
            ))}
          </div>
        </div>
        <div className="compare-chart-body">
          <MultiLineChart series={series} height={340} />
          {!series.length ? (
            <Empty description="添加标的并点击计算后显示对比图" />
          ) : null}
        </div>
      </div>

      <div className="panel-card">
        <div className="panel-toolbar">
          <div className="panel-toolbar-title">
            <SwapOutlined />
            区间指标
          </div>
        </div>
        <Table
          className="app-table"
          rowKey="key"
          dataSource={metrics}
          columns={tableColumns}
          pagination={false}
          scroll={{ x: 720 }}
          locale={{ emptyText: <Empty description="暂无对比结果" /> }}
        />
      </div>
    </div>
  );
}
