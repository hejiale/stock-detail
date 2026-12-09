import { useEffect, useMemo, useState } from "react";
import { Button, Empty, Table, Tag } from "antd";
import {
  FireOutlined,
  FundOutlined,
  RiseOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import { ChangeCell, NameCell } from "../components/Cells";
import {
  fetchRank,
  formatMarketCap,
  formatPct,
  isNum,
  marketApi,
  toneOf
} from "../lib/market";
import { fetchExtra, clearExtraCache } from "../lib/extraData";
import { useAppNav } from "../lib/AppContext";

function bucketLabel(bucket) {
  if (bucket <= -11) return "≤ -10%";
  if (bucket >= 11) return "≥ +10%";
  if (bucket === 0) return "0%";
  return `${bucket > 0 ? "+" : ""}${bucket}%`;
}

export default function SentimentPage() {
  const { openStock } = useAppNav();
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [overview, setOverview] = useState(null);
  const [limits, setLimits] = useState(null);
  const [indices, setIndices] = useState([]);
  const [sectors, setSectors] = useState([]);
  const [gainers, setGainers] = useState([]);
  const [losers, setLosers] = useState([]);
  const [extra, setExtra] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    Promise.allSettled([
      marketApi().loadMarketOverview("cn"),
      marketApi().loadCnLimitUpDown(),
      marketApi().loadCnIndices(),
      marketApi().loadCnSectorBoards(),
      fetchRank("cn", "gainers", 10, 1),
      fetchRank("cn", "losers", 10, 1),
      fetchExtra("sentiment", {}, { force: version > 0 })
    ]).then((results) => {
      if (!alive) return;
      const pick = (index, fallback) =>
        results[index]?.status === "fulfilled" ? results[index].value : fallback;
      setOverview(pick(0, null));
      setLimits(pick(1, null));
      setIndices(pick(2, []));
      setSectors(pick(3, []));
      setGainers(pick(4, { list: [] }).list || []);
      setLosers(pick(5, { list: [] }).list || []);
      setExtra(pick(6, null));
      if (results.every((item) => item.status === "rejected")) {
        setError("市场情绪数据加载失败");
      }
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [version]);

  const distribution = useMemo(() => {
    const rows = extra?.fenbu || [];
    const max = Math.max(1, ...rows.map((row) => Number(row.count) || 0));
    return rows.map((row) => ({
      ...row,
      label: bucketLabel(Number(row.bucket)),
      width: Math.max(2, ((Number(row.count) || 0) / max) * 100)
    }));
  }, [extra]);

  const breadth = useMemo(() => {
    let up = 0;
    let down = 0;
    let flat = 0;
    let hasData = false;
    (extra?.fenbu || []).forEach((row) => {
      const bucket = Number(row.bucket);
      const count = Number(row.count);
      if (!Number.isFinite(bucket) || !Number.isFinite(count)) return;
      hasData = true;
      if (bucket > 0) up += count;
      else if (bucket < 0) down += count;
      else flat += count;
    });
    return {
      up: isNum(overview?.up) ? overview.up : hasData ? up : null,
      down: isNum(overview?.down) ? overview.down : hasData ? down : null,
      flat: isNum(overview?.flat) ? overview.flat : hasData ? flat : null,
      amount: overview?.amount ?? null
    };
  }, [overview, extra]);

  const indexRows = useMemo(
    () => (indices || []).filter((row) => isNum(row.change)),
    [indices]
  );

  const sectorRows = useMemo(
    () =>
      [...(sectors || [])]
        .filter((row) => isNum(row.change))
        .sort((a, b) => Number(b.change) - Number(a.change))
        .slice(0, 12),
    [sectors]
  );

  const refresh = () => {
    clearExtraCache();
    setVersion((value) => value + 1);
  };

  const money = extra?.moneyFlow || {};
  const north = money.northbound || {};
  const main = money.main || {};

  return (
    <div className="page-wrap">
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            市场情绪
            <Tag>SENTIMENT</Tag>
          </h1>
          <div className="page-sub">
            <span>A股全市场涨跌分布</span>
            <span>{extra?.qdate ? `数据日期 ${extra.qdate}` : "按最近交易日统计"}</span>
          </div>
        </div>
        <div className="page-head-actions">
          <Button icon={<ThunderboltOutlined />} loading={loading} onClick={refresh}>
            刷新
          </Button>
        </div>
      </div>

      <div className="stat-strip">
        <div className="stat-card">
          <div className="stat-label">上涨 / 下跌</div>
          <div className="stat-value">
            <span className="up">{breadth.up ?? "--"}</span>
            <span className="muted" style={{ margin: "0 6px", fontSize: 15 }}>/</span>
            <span className="down">{breadth.down ?? "--"}</span>
          </div>
          <div className="stat-sub">平盘 {breadth.flat ?? "--"} 家</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">涨停 / 跌停</div>
          <div className="stat-value">
            <span className="up">{limits?.limitUp ?? "--"}</span>
            <span className="muted" style={{ margin: "0 6px", fontSize: 15 }}>/</span>
            <span className="down">{limits?.limitDown ?? "--"}</span>
          </div>
          <div className="stat-sub">东方财富涨跌停池</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">两市成交额</div>
          <div className="stat-value">{formatMarketCap(overview?.amount)}</div>
          <div className="stat-sub">沪深京合计</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">北向资金</div>
          <div className={`stat-value ${toneOf(north.total)}`}>
            {formatMarketCap(north.total)}
          </div>
          <div className="stat-sub">{north.date || "当日净流入"}</div>
        </div>
      </div>

      <div className="sentiment-grid">
        <section className="panel-card sentiment-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <RiseOutlined />
              涨跌分布
            </div>
          </div>
          <div className="sentiment-dist">
            {distribution.length ? (
              distribution.map((row) => (
                <div className="sentiment-bar-row" key={row.bucket}>
                  <span className="sentiment-bar-label">{row.label}</span>
                  <div className="sentiment-bar">
                    <i
                      className={
                        row.bucket > 0 ? "up-bg" : row.bucket < 0 ? "down-bg" : "flat-bg"
                      }
                      style={{ width: `${row.width}%` }}
                    />
                  </div>
                  <b>{row.count}</b>
                </div>
              ))
            ) : (
              <Empty description="暂无涨跌分布数据" />
            )}
          </div>
        </section>

        <section className="panel-card sentiment-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <FundOutlined />
              资金流向
            </div>
          </div>
          <div className="sentiment-money">
            <div className="sentiment-money-card">
              <span>北向合计</span>
              <b className={toneOf(north.total)}>{formatMarketCap(north.total)}</b>
              <em>沪股通 {formatMarketCap(north.sh)}</em>
              <em>深股通 {formatMarketCap(north.sz)}</em>
            </div>
            <div className="sentiment-money-card">
              <span>上证主力净流入</span>
              <b className={toneOf(main.net)}>{formatMarketCap(main.net)}</b>
              <em>{main.date || "最近交易日"}</em>
            </div>
            <div className="sentiment-money-card">
              <span>主要指数</span>
              <div className="sentiment-index-list">
                {indexRows.slice(0, 5).map((row) => (
                  <div key={row.code}>
                    <span>{row.name || row.label}</span>
                    <b className={toneOf(row.change)}>{formatPct(row.change)}</b>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="sentiment-grid sentiment-grid-bottom">
        <section className="panel-card sentiment-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <FireOutlined />
              领涨板块
            </div>
          </div>
          <Table
            className="app-table"
            rowKey={(row) => row.code || row.name}
            loading={loading}
            dataSource={sectorRows}
            columns={[
              {
                title: "板块",
                dataIndex: "name",
                render: (value, row) => (
                  <div className="name-cell">
                    <span className="name-main">{value}</span>
                    <span className="name-code">{row.leader || ""}</span>
                  </div>
                )
              },
              {
                title: "涨跌幅",
                dataIndex: "change",
                align: "right",
                render: (value) => <ChangeCell value={value} />
              },
              {
                title: "上涨 / 下跌",
                align: "right",
                render: (_, row) => (
                  <span className="num">
                    <i className="up">{row.upCount || 0}</i>
                    <i className="muted"> / </i>
                    <i className="down">{row.downCount || 0}</i>
                  </span>
                )
              }
            ]}
            pagination={false}
            scroll={{ x: 520 }}
            locale={{ emptyText: <Empty description={error || "暂无板块数据"} /> }}
          />
        </section>

        <section className="panel-card sentiment-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <ThunderboltOutlined />
              涨跌榜前列
            </div>
          </div>
          <div className="sentiment-movers">
            {[
              { title: "领涨", rows: gainers, tone: "up" },
              { title: "领跌", rows: losers, tone: "down" }
            ].map((group) => (
              <div className="sentiment-mover-group" key={group.title}>
                <div className="sentiment-mover-title">{group.title}</div>
                {group.rows.slice(0, 6).map((row) => (
                  <button
                    type="button"
                    className="sentiment-mover-row"
                    key={row.code}
                    onClick={() => openStock(row, "cn")}
                  >
                    <NameCell name={row.name} code={row.code} />
                    <span className={toneOf(row.change)}>{formatPct(row.change)}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
