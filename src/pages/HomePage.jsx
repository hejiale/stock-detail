import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Skeleton, Tag } from "antd";
import {
  FullscreenExitOutlined,
  FullscreenOutlined,
  LineChartOutlined,
  ReloadOutlined,
  StarOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import { useAppNav } from "../lib/AppContext";
import {
  clearIntradayCache,
  formatMarketCap,
  formatPct,
  formatPrice,
  isNum,
  loadIntradayCached,
  marketApi,
  toneOf
} from "../lib/market";
import { loadWatchlistContext } from "../lib/watchlistContext";
import { LineChart } from "../components/Charts";
import MultiLineChart from "../components/MultiLineChart";

function marketIdFromLabel(label) {
  const text = String(label || "");
  if (text.includes("美")) return "us";
  if (text.includes("港")) return "hk";
  if (text.includes("日")) return "jp";
  if (text.includes("韩")) return "kr";
  return "cn";
}

function changeText(value) {
  if (!isNum(value)) return "--";
  return formatPct(value);
}

const INDEX_GROUPS = [
  { id: "cn", label: "A股", key: "cnIndices" },
  { id: "us", label: "美股", key: "usIndices" },
  { id: "hk", label: "港股", key: "hkIndices" }
];

const INDEX_COLORS = [
  "#ff6b6b",
  "#f5b83d",
  "#4c9dff",
  "#a78bfa",
  "#22c77a",
  "#fb923c"
];

export default function HomePage() {
  const { message } = App.useApp();
  const { navigate, openStock, openFund, refreshKey } = useAppNav();
  const pageRef = useRef(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const isFullscreen = nativeFullscreen || fallbackFullscreen;
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [trendState, setTrendState] = useState({ loading: true, list: [] });
  const [indexGroup, setIndexGroup] = useState("cn");
  const [indexChart, setIndexChart] = useState({ loading: true, series: [] });
  const [data, setData] = useState({
    cnIndices: [],
    usIndices: [],
    hkIndices: [],
    overview: null,
    limits: null,
    watch: null
  });

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const load = async () => {
      const results = await Promise.allSettled([
        marketApi().loadCnIndices(),
        marketApi().loadUsIndices(),
        marketApi().loadHkIndices(),
        marketApi().loadMarketOverview("cn"),
        marketApi().loadCnLimitUpDown(),
        loadWatchlistContext()
      ]);
      if (!alive) return;
      const pick = (index, fallback) =>
        results[index]?.status === "fulfilled" ? results[index].value : fallback;
      setData({
        cnIndices: pick(0, []),
        usIndices: pick(1, []),
        hkIndices: pick(2, []),
        overview: pick(3, null),
        limits: pick(4, null),
        watch: pick(5, null)
      });
      setLoading(false);
    };
    load();
    return () => {
      alive = false;
    };
  }, [version, refreshKey]);

  useEffect(() => {
    if (!data.cnIndices.length) {
      setTrendState({ loading: false, list: [] });
      return undefined;
    }
    let alive = true;
    setTrendState((prev) => ({ ...prev, loading: true }));
    const defs = [
      { code: "000001", market: 1, name: "上证指数" },
      { code: "399001", market: 0, name: "深证成指" },
      { code: "399088", market: 0, name: "深创100" }
    ];
    Promise.allSettled(defs.map((item) => loadIntradayCached(item))).then(
      (results) => {
        if (!alive) return;
        const list = results
          .map((result, index) => {
            const def = defs[index];
            const quote =
              data.cnIndices.find((row) => String(row.code) === def.code) || {};
            const trend = result.status === "fulfilled" ? result.value : null;
            const trendPreClose = Number(trend?.preClose);
            const quotePreClose =
              isNum(quote.price) && isNum(quote.change)
                ? Number(quote.price) / (1 + Number(quote.change) / 100)
                : null;
            const preClose =
              Number.isFinite(trendPreClose) && trendPreClose > 0
                ? trendPreClose
                : quotePreClose;
            const points =
              preClose > 0 && trend?.points?.length
                ? trend.points
                    .map((point) => ({
                      label: point.time,
                      value: (Number(point.price) / preClose - 1) * 100
                    }))
                    .filter((point) => Number.isFinite(point.value))
                : [];
            const lastPrice = Number(trend?.points?.at(-1)?.price);
            const derivedChange =
              preClose > 0 && Number.isFinite(lastPrice)
                ? (lastPrice / preClose - 1) * 100
                : null;
            return {
              ...def,
              change: isNum(quote.change) ? quote.change : derivedChange,
              points
            };
          })
          .filter((item) => item.points.length);
        setTrendState({ loading: false, list });
      }
    );
    return () => {
      alive = false;
    };
  }, [version, refreshKey, data.cnIndices]);

  useEffect(() => {
    const group = INDEX_GROUPS.find((item) => item.id === indexGroup) || INDEX_GROUPS[0];
    const rows = data[group.key] || [];
    if (!rows.length) {
      setIndexChart({ loading: false, series: [] });
      return undefined;
    }
    let alive = true;
    setIndexChart((prev) => ({ ...prev, loading: true }));
    Promise.all(rows.map((row) => loadIntradayCached(row))).then((trends) => {
      if (!alive) return;
      const series = rows
        .map((row, index) => {
          const trend = trends[index];
          const trendPreClose = Number(trend?.preClose);
          const quotePreClose =
            isNum(row.price) && isNum(row.change)
              ? Number(row.price) / (1 + Number(row.change) / 100)
              : null;
          const preClose =
            Number.isFinite(trendPreClose) && trendPreClose > 0
              ? trendPreClose
              : quotePreClose;
          const points =
            preClose > 0 && trend?.points?.length
              ? trend.points
                  .map((point) => ({
                    label: point.time,
                    value: (Number(point.price) / preClose - 1) * 100
                  }))
                  .filter((point) => Number.isFinite(point.value))
              : [];
          return {
            name: row.name || row.label || row.code,
            color: INDEX_COLORS[index % INDEX_COLORS.length],
            price: row.price,
            change: row.change,
            points
          };
        })
        .filter((item) => item.points.length);
      setIndexChart({ loading: false, series });
    });
    return () => {
      alive = false;
    };
  }, [indexGroup, version, refreshKey, data.cnIndices, data.usIndices, data.hkIndices]);

  const watchStocks = useMemo(() => {
    const rows = data.watch?.stocks || [];
    return [...rows].sort(
      (a, b) => Number(b.changePercent || 0) - Number(a.changePercent || 0)
    );
  }, [data.watch]);

  const watchFunds = useMemo(() => {
    const rows = data.watch?.funds || [];
    return [...rows].sort(
      (a, b) => Number(b.dayChangePercent || 0) - Number(a.dayChangePercent || 0)
    );
  }, [data.watch]);

  const breadth = data.overview || {};

  useEffect(() => {
    const sync = () => {
      const active = document.fullscreenElement || document.webkitFullscreenElement;
      setNativeFullscreen(active === pageRef.current);
    };
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);

  useEffect(() => {
    if (!fallbackFullscreen) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => {
      if (event.key === "Escape") setFallbackFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [fallbackFullscreen]);

  const toggleFullscreen = async () => {
    const el = pageRef.current;
    if (!el) return;
    if (fallbackFullscreen) {
      setFallbackFullscreen(false);
      return;
    }
    if (nativeFullscreen) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      try {
        if (exit) await exit.call(document);
      } catch {
        /* ignore */
      }
      setNativeFullscreen(false);
      return;
    }
    const request = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!request) {
      setFallbackFullscreen(true);
      return;
    }
    try {
      await request.call(el);
    } catch {
      setFallbackFullscreen(true);
      message.info("当前浏览器限制原生全屏，已切换为页面内全屏");
    }
  };

  const refresh = () => {
    clearIntradayCache();
    setVersion((value) => value + 1);
  };

  return (
    <div
      ref={pageRef}
      className={`page-wrap dashboard-page${fallbackFullscreen ? " is-fallback-fullscreen" : ""}`}
    >
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            今日驾驶舱
            <Tag>TODAY</Tag>
          </h1>
        </div>
        <div className="page-head-actions">
          <Button
            icon={isFullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? "退出全屏" : "全屏"}
          </Button>
          <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
            刷新
          </Button>
        </div>
      </div>

      <div className="dash-grid">
        <section className="panel-card dash-panel dash-temperature-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <ThunderboltOutlined />
              市场温度
            </div>
            <div className="panel-toolbar-actions">
              <Button size="small" type="text" onClick={() => navigate("sentiment")}>
                详情
              </Button>
            </div>
          </div>
          <div className="dash-temperature-grid">
            <div className="dash-temperature-item">
              <span>上涨 / 下跌</span>
              <b>
                <i className="up">{breadth.up ?? "--"}</i>
                <i className="muted"> / </i>
                <i className="down">{breadth.down ?? "--"}</i>
              </b>
            </div>
            <div className="dash-temperature-item">
              <span>涨停 / 跌停</span>
              <b>
                <i className="up">{data.limits?.limitUp ?? "--"}</i>
                <i className="muted"> / </i>
                <i className="down">{data.limits?.limitDown ?? "--"}</i>
              </b>
            </div>
            <div className="dash-temperature-item">
              <span>两市成交额</span>
              <b>{formatMarketCap(breadth.amount)}</b>
            </div>
            <div className="dash-temperature-item">
              <span>平盘家数</span>
              <b>{breadth.flat ?? "--"}</b>
            </div>
          </div>
        </section>

        <section className="panel-card dash-panel dash-trend-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <LineChartOutlined />
              主要指数涨跌幅
            </div>
            <div className="panel-toolbar-actions">
              <span className="panel-hint">当日分时 · 相对昨收</span>
            </div>
          </div>
          {trendState.loading ? (
            <div className="dash-trend-grid">
              {[0, 1, 2].map((item) => (
                <div className="dash-trend-card" key={item}>
                  <Skeleton active title={false} paragraph={{ rows: 3 }} />
                </div>
              ))}
            </div>
          ) : trendState.list.length ? (
            <div className="dash-trend-grid">
              {trendState.list.map((item) => (
                <div className="dash-trend-card" key={item.code}>
                  <div className="dash-trend-head">
                    <span>{item.name}</span>
                    <b className={toneOf(item.change)}>{formatPct(item.change)}</b>
                  </div>
                  <LineChart
                    points={item.points}
                    baseline={0}
                    height={150}
                    valueFormatter={(value) => `${Number(value).toFixed(2)}%`}
                    emptyText="暂无分时数据"
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="dash-empty dash-trend-empty">暂无指数分时数据</div>
          )}
        </section>

        <section className="panel-card dash-panel dash-index-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <LineChartOutlined />
              全球指数
            </div>
            <div className="panel-toolbar-actions">
              <div className="watch-type-bar">
                {INDEX_GROUPS.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    className={`watch-type-pill ${indexGroup === group.id ? "active" : ""}`}
                    onClick={() => setIndexGroup(group.id)}
                  >
                    {group.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="dash-index-chart">
            {indexChart.loading ? (
              <Skeleton active title={false} paragraph={{ rows: 5 }} />
            ) : indexChart.series.length ? (
              <MultiLineChart
                series={indexChart.series}
                height={255}
                normalize={false}
                baseline={0}
                axisFormatter={(value) => `${Number(value).toFixed(1)}%`}
                valueFormatter={(value) => `${Number(value).toFixed(2)}%`}
                emptyText="暂无指数走势"
              />
            ) : (
              <div className="dash-empty">暂无指数分时数据</div>
            )}
          </div>
          <div className="dash-index-legend">
            {indexChart.series.map((item) => (
              <div className="dash-index-legend-item" key={item.name}>
                <span className="dash-index-legend-dot" style={{ background: item.color }} />
                <span className="dash-index-legend-name">{item.name}</span>
                <b>{isNum(item.price) ? formatPrice(item.price) : "--"}</b>
                <em className={toneOf(item.change)}>{changeText(item.change)}</em>
              </div>
            ))}
          </div>
        </section>

        <section className="panel-card dash-panel dash-watch-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <StarOutlined />
              我的自选
            </div>
            <div className="panel-toolbar-actions">
              <Button size="small" type="text" onClick={() => navigate("watch:stocks")}>
                个股
              </Button>
              <Button size="small" type="text" onClick={() => navigate("watch:funds")}>
                基金
              </Button>
            </div>
          </div>
          <div className="dash-watch-body">
            {loading ? (
              <Skeleton active paragraph={{ rows: 4 }} />
            ) : watchStocks.length || watchFunds.length ? (
              <>
                <div className="dash-watch-summary">
                  <span>{data.watch?.counts?.stocks || 0} 只股票</span>
                  <span>{data.watch?.counts?.funds || 0} 只基金</span>
                </div>
                <div className="dash-watch-list">
                  {watchStocks.length ? (
                    <div className="dash-watch-group-label">股票 · {watchStocks.length}</div>
                  ) : null}
                  {watchStocks.map((row) => (
                    <button
                      key={`stock-${row.code}`}
                      type="button"
                      className="dash-watch-row"
                      onClick={() => openStock({ ...row, market: null }, marketIdFromLabel(row.market))}
                    >
                      <span className="dash-watch-name">
                        {row.name}
                        <em>{row.code}</em>
                      </span>
                      <span className={toneOf(row.changePercent)}>
                        {changeText(row.changePercent)}
                      </span>
                    </button>
                  ))}
                  {watchFunds.length ? (
                    <div className="dash-watch-group-label">基金 · {watchFunds.length}</div>
                  ) : null}
                  {watchFunds.map((row) => (
                    <button
                      key={`fund-${row.code}`}
                      type="button"
                      className="dash-watch-row"
                      onClick={() => openFund(row.code, row.name)}
                    >
                      <span className="dash-watch-name">
                        {row.name}
                        <em>{row.code} · 基金</em>
                      </span>
                      <span className={toneOf(row.dayChangePercent)}>
                        {changeText(row.dayChangePercent)}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="还没有自选"
              >
                <Button type="primary" onClick={() => navigate("market:cn")}>
                  去行情页添加
                </Button>
              </Empty>
            )}
          </div>
        </section>



      </div>
    </div>
  );
}
