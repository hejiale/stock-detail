import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Skeleton, Tag } from "antd";
import {
  ArrowRightOutlined,
  CalendarOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  GlobalOutlined,
  LineChartOutlined,
  ReloadOutlined,
  RiseOutlined,
  StarOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import { useAppNav } from "../lib/AppContext";
import {
  formatMarketCap,
  formatPct,
  formatPrice,
  isNum,
  marketApi,
  toneOf
} from "../lib/market";
import { loadWatchlistContext } from "../lib/watchlistContext";
import { fetchExtra, clearExtraCache } from "../lib/extraData";

function marketIdFromLabel(label) {
  const text = String(label || "");
  if (text.includes("美")) return "us";
  if (text.includes("港")) return "hk";
  if (text.includes("日")) return "jp";
  if (text.includes("韩")) return "kr";
  return "cn";
}

function valueText(value, unit = "") {
  if (!isNum(value)) return "--";
  return `${Number(value).toFixed(unit === "%" ? 2 : 1)}${unit}`;
}

function changeText(value) {
  if (!isNum(value)) return "--";
  return formatPct(value);
}

export default function HomePage() {
  const { message } = App.useApp();
  const { navigate, openStock, openFund, refreshKey } = useAppNav();
  const pageRef = useRef(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const isFullscreen = nativeFullscreen || fallbackFullscreen;
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [data, setData] = useState({
    cnIndices: [],
    usIndices: [],
    hkIndices: [],
    overview: null,
    limits: null,
    watch: null,
    macro: null,
    calendar: null,
    metals: null,
    oil: null,
    crypto: null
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
        loadWatchlistContext(),
        fetchExtra("macro", {}, { force: version > 0 }),
        fetchExtra("calendar", {}, { force: version > 0 }),
        marketApi().loadMetalsQuotes("spotIntl"),
        marketApi().loadOilQuotes("intl"),
        marketApi().loadCryptoQuotes()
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
        watch: pick(5, null),
        macro: pick(6, null),
        calendar: pick(7, null),
        metals: pick(8, null),
        oil: pick(9, null),
        crypto: pick(10, null)
      });
      setLoading(false);
    };
    load();
    return () => {
      alive = false;
    };
  }, [version, refreshKey]);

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
  const macroUs = data.macro?.us || {};
  const macroMarket = data.macro?.market || {};
  const upcoming = useMemo(() => {
    const calendar = data.calendar || {};
    const rows = [
      ...(calendar.earnings || []).slice(0, 3).map((row) => ({
        type: "财报",
        date: row.appointDate,
        title: `${row.name || row.code} 预约披露 ${row.reportDate || ""}`.trim()
      })),
      ...(calendar.ipo || []).slice(0, 2).map((row) => ({
        type: "IPO",
        date: row.applyDate,
        title: `${row.name || row.code} 申购`
      })),
      ...(calendar.dividends || []).slice(0, 2).map((row) => ({
        type: "分红",
        date: row.exDate,
        title: `${row.name || row.code} ${row.plan || "除权除息"}`
      }))
    ];
    const today = new Date().toLocaleDateString("en-CA");
    return rows
      .filter((row) => row.date && String(row.date) >= today)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .slice(0, 6);
  }, [data.calendar]);

  const commodity = useMemo(() => {
    const gold = (data.metals?.list || []).find((row) =>
      /黄金|金/.test(String(row.name || ""))
    );
    const oil = (data.oil?.list || [])[0];
    const btc = (data.crypto?.list || []).find((row) =>
      /BTC|比特币/i.test(`${row.code} ${row.name}`)
    );
    return [
      gold && { label: "现货黄金", value: gold.price, change: gold.change, unit: "$" },
      oil && { label: "国际原油", value: oil.price, change: oil.change, unit: "$" },
      btc && { label: "BTC", value: btc.price, change: btc.change, unit: "$" }
    ].filter(Boolean);
  }, [data.metals, data.oil, data.crypto]);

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
    clearExtraCache();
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
          <div className="page-sub">
            <span>{new Date().toLocaleDateString("zh-CN", { dateStyle: "full" })}</span>
            <span>行情、自选、宏观与事件一屏总览</span>
          </div>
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

      <div className="dash-shortcuts">
        {[
          { key: "sentiment", label: "市场情绪", icon: <RiseOutlined /> },
          { key: "macro", label: "宏观面板", icon: <GlobalOutlined /> },
          { key: "news", label: "新闻日历", icon: <CalendarOutlined /> }
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            className="dash-shortcut"
            onClick={() => navigate(item.key)}
          >
            <span className="dash-shortcut-icon">{item.icon}</span>
            <span>{item.label}</span>
            <ArrowRightOutlined />
          </button>
        ))}
      </div>

      <div className="dash-grid">
        <section className="panel-card dash-panel dash-index-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <LineChartOutlined />
              全球指数
            </div>
            <div className="panel-toolbar-actions">
              <span className="panel-hint">点击指数进入对应市场</span>
            </div>
          </div>
          <div className="dash-index-groups">
            {[
              { label: "A股", rows: data.cnIndices, market: "cn" },
              { label: "美股", rows: data.usIndices, market: "us" },
              { label: "港股", rows: data.hkIndices, market: "hk" }
            ].map((group) => (
              <div className="dash-index-group" key={group.label}>
                <div className="dash-group-label">{group.label}</div>
                <div className="dash-index-grid">
                  {(group.rows || []).slice(0, 5).map((row) => (
                    <button
                      key={`${group.market}-${row.code}`}
                      type="button"
                      className="dash-index-card"
                      onClick={() => navigate(`market:${group.market}`)}
                    >
                      <span className="dash-index-name">{row.name || row.label || row.code}</span>
                      <span className="dash-index-price">
                        {isNum(row.price) ? formatPrice(row.price) : "--"}
                      </span>
                      <span className={`dash-index-change ${toneOf(row.change)}`}>
                        {changeText(row.change)}
                      </span>
                    </button>
                  ))}
                  {!group.rows?.length ? (
                    <div className="dash-empty">暂无指数数据</div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel-card dash-panel">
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

        <section className="panel-card dash-panel">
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
          <div className="dash-metric-grid">
            <div className="dash-metric">
              <span>上涨 / 下跌</span>
              <b>
                <i className="up">{breadth.up ?? "--"}</i>
                <i className="muted"> / </i>
                <i className="down">{breadth.down ?? "--"}</i>
              </b>
            </div>
            <div className="dash-metric">
              <span>涨停 / 跌停</span>
              <b>
                <i className="up">{data.limits?.limitUp ?? "--"}</i>
                <i className="muted"> / </i>
                <i className="down">{data.limits?.limitDown ?? "--"}</i>
              </b>
            </div>
            <div className="dash-metric">
              <span>两市成交额</span>
              <b>{formatMarketCap(breadth.amount)}</b>
            </div>
            <div className="dash-metric">
              <span>平盘家数</span>
              <b>{breadth.flat ?? "--"}</b>
            </div>
          </div>
          <div className="dash-assets">
            {commodity.map((item) => (
              <div className="dash-asset" key={item.label}>
                <span>{item.label}</span>
                <b>{isNum(item.value) ? item.unit + formatPrice(item.value) : "--"}</b>
                <em className={toneOf(item.change)}>{changeText(item.change)}</em>
              </div>
            ))}
          </div>
        </section>

        <section className="panel-card dash-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <GlobalOutlined />
              宏观快照
            </div>
            <div className="panel-toolbar-actions">
              <Button size="small" type="text" onClick={() => navigate("macro")}>
                全部
              </Button>
            </div>
          </div>
          <div className="dash-macro-grid">
            {[
              { label: "美国 CPI", item: macroUs.cpi },
              { label: "ISM PMI", item: macroUs.pmi },
              { label: "非农", item: macroUs.nfp },
              { label: "失业率", item: macroUs.unemployment }
            ].map(({ label, item }) => (
              <div className="dash-macro-card" key={label}>
                <span>{label}</span>
                <b>{valueText(item?.value, item?.unit)}</b>
                <em>{item?.date || "--"}</em>
              </div>
            ))}
            <div className="dash-macro-card">
              <span>美元指数</span>
              <b>{valueText(macroMarket.dxy?.price)}</b>
              <em className={toneOf(macroMarket.dxy?.changePct)}>
                {changeText(macroMarket.dxy?.changePct)}
              </em>
            </div>
            <div className="dash-macro-card">
              <span>VIX 代理</span>
              <b>{valueText(macroMarket.vixy?.price)}</b>
              <em className={toneOf(macroMarket.vixy?.changePct)}>
                {changeText(macroMarket.vixy?.changePct)}
              </em>
            </div>
          </div>
        </section>

        <section className="panel-card dash-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <CalendarOutlined />
              接下来
            </div>
            <div className="panel-toolbar-actions">
              <Button size="small" type="text" onClick={() => navigate("news")}>
                日历
              </Button>
            </div>
          </div>
          <div className="dash-calendar-list">
            {upcoming.length ? (
              upcoming.map((row, index) => (
                <div className="dash-calendar-row" key={`${row.type}-${row.title}-${index}`}>
                  <span className="dash-calendar-date">{row.date}</span>
                  <Tag>{row.type}</Tag>
                  <span className="dash-calendar-title">{row.title}</span>
                </div>
              ))
            ) : (
              <div className="dash-empty">暂无即将发生的财经事件</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
