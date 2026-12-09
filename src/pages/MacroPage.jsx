import { useEffect, useMemo, useState } from "react";
import { Button, Empty, Table, Tag } from "antd";
import {
  BankOutlined,
  GlobalOutlined,
  LineChartOutlined,
  ReloadOutlined
} from "@ant-design/icons";
import { LineChart } from "../components/Charts";
import { formatPct, isNum, marketApi, toneOf } from "../lib/market";
import { fetchExtra, clearExtraCache } from "../lib/extraData";

function valueText(item) {
  if (!item || !isNum(item.value)) return "--";
  return `${Number(item.value).toFixed(item.unit === "%" ? 2 : 1)}${item.unit || ""}`;
}

function seriesPoints(item) {
  return (item?.series || []).map((row) => ({
    label: row.date,
    value: row.value
  }));
}

export default function MacroPage() {
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [macro, setMacro] = useState(null);
  const [treasury, setTreasury] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    Promise.allSettled([
      fetchExtra("macro", {}, { force: version > 0 }),
      marketApi().loadFedRates("treasury")
    ]).then((results) => {
      if (!alive) return;
      const macroResult = results[0];
      const treasuryResult = results[1];
      setMacro(macroResult.status === "fulfilled" ? macroResult.value : null);
      setTreasury(treasuryResult.status === "fulfilled" ? treasuryResult.value : null);
      if (macroResult.status === "rejected") {
        setError(macroResult.reason?.message || "宏观数据加载失败");
      }
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [version]);

  const us = macro?.us || {};
  const cn = macro?.cn || {};
  const market = macro?.market || {};
  const treasuryRows = useMemo(() => (treasury?.list || []).slice(0, 12), [treasury]);
  const latestTreasury = treasuryRows[0] || null;
  const spread = useMemo(() => {
    if (!latestTreasury) return null;
    const ten = Number(latestTreasury["10Y"]);
    const two = Number(latestTreasury["2Y"]);
    return Number.isFinite(ten) && Number.isFinite(two) ? ten - two : null;
  }, [latestTreasury]);

  const refresh = () => {
    clearExtraCache();
    setVersion((value) => value + 1);
  };

  return (
    <div className="page-wrap">
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            全球宏观面板
            <Tag>MACRO</Tag>
          </h1>
          <div className="page-sub">
            <span>美国通胀 / 就业 / PMI / 美元 / 波动率</span>
            <span>美债收益率曲线</span>
          </div>
        </div>
        <div className="page-head-actions">
          <Button icon={<ReloadOutlined />} loading={loading} onClick={refresh}>
            刷新
          </Button>
        </div>
      </div>

      {error ? <div className="panel-error">{error}</div> : null}

      <div className="stat-strip macro-stat-strip">
        <div className="stat-card">
          <div className="stat-label">美国 CPI 同比</div>
          <div className="stat-value">{valueText(us.cpi)}</div>
          <div className="stat-sub">{us.cpi?.date || "--"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">美国 ISM PMI</div>
          <div className="stat-value">{valueText(us.pmi)}</div>
          <div className="stat-sub">{us.pmi?.date || "--"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">新增非农</div>
          <div className="stat-value">{valueText(us.nfp)}</div>
          <div className="stat-sub">{us.nfp?.date || "--"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">失业率</div>
          <div className="stat-value">{valueText(us.unemployment)}</div>
          <div className="stat-sub">{us.unemployment?.date || "--"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">美元指数</div>
          <div className="stat-value">
            {market.dxy?.price == null ? "--" : Number(market.dxy.price).toFixed(2)}
          </div>
          <div className={`stat-sub ${toneOf(market.dxy?.changePct)}`}>
            {formatPct(market.dxy?.changePct)}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">VIX 代理</div>
          <div className="stat-value">
            {market.vixy?.price == null ? "--" : Number(market.vixy.price).toFixed(2)}
          </div>
          <div className={`stat-sub ${toneOf(market.vixy?.changePct)}`}>
            VIXY · {formatPct(market.vixy?.changePct)}
          </div>
        </div>
      </div>

      <div className="macro-grid">
        <section className="panel-card macro-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <GlobalOutlined />
              美国通胀
            </div>
            <div className="panel-toolbar-actions">
              <span className="panel-hint">CPI / 核心 CPI 同比</span>
            </div>
          </div>
          <div className="macro-chart-body">
            <div>
              <div className="macro-chart-title">CPI 同比</div>
              <LineChart
                points={seriesPoints(us.cpi)}
                height={190}
                valueFormatter={(value) => `${Number(value).toFixed(1)}%`}
              />
            </div>
            <div>
              <div className="macro-chart-title">核心 CPI 同比</div>
              <LineChart
                points={seriesPoints(us.coreCpi)}
                height={190}
                valueFormatter={(value) => `${Number(value).toFixed(1)}%`}
              />
            </div>
          </div>
        </section>

        <section className="panel-card macro-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <LineChartOutlined />
              就业与景气
            </div>
          </div>
          <div className="macro-chart-body">
            <div>
              <div className="macro-chart-title">ISM 制造业 PMI</div>
              <LineChart
                points={seriesPoints(us.pmi)}
                height={190}
                valueFormatter={(value) => Number(value).toFixed(1)}
              />
            </div>
            <div>
              <div className="macro-chart-title">失业率</div>
              <LineChart
                points={seriesPoints(us.unemployment)}
                height={190}
                valueFormatter={(value) => `${Number(value).toFixed(1)}%`}
              />
            </div>
          </div>
        </section>
      </div>

      <div className="macro-grid">
        <section className="panel-card macro-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <BankOutlined />
              美债收益率曲线
            </div>
            <div className="panel-toolbar-actions">
              <span className="panel-hint">
                2s10s {spread == null ? "--" : `${(spread * 100).toFixed(0)} BP`}
              </span>
            </div>
          </div>
          <Table
            className="app-table"
            rowKey={(row, index) => `${row.date || ""}-${index}`}
            loading={loading}
            dataSource={treasuryRows}
            columns={[
              { title: "日期", dataIndex: "date", width: 110 },
              {
                title: "2Y",
                dataIndex: "2Y",
                align: "right",
                render: (value) => <span className="num">{isNum(value) ? `${Number(value).toFixed(2)}%` : "--"}</span>
              },
              {
                title: "5Y",
                dataIndex: "5Y",
                align: "right",
                render: (value) => <span className="num">{isNum(value) ? `${Number(value).toFixed(2)}%` : "--"}</span>
              },
              {
                title: "10Y",
                dataIndex: "10Y",
                align: "right",
                render: (value) => <span className="num">{isNum(value) ? `${Number(value).toFixed(2)}%` : "--"}</span>
              },
              {
                title: "30Y",
                dataIndex: "30Y",
                align: "right",
                render: (value) => <span className="num">{isNum(value) ? `${Number(value).toFixed(2)}%` : "--"}</span>
              },
              {
                title: "2s10s",
                dataIndex: "spread2s10s",
                align: "right",
                render: (value) => (
                  <span className={`num ${toneOf(value)}`}>
                    {isNum(value) ? `${(Number(value) * 100).toFixed(0)} BP` : "--"}
                  </span>
                )
              }
            ]}
            pagination={false}
            scroll={{ x: 620 }}
            locale={{ emptyText: <Empty description="暂无美债数据" /> }}
          />
        </section>

        <section className="panel-card macro-panel">
          <div className="panel-toolbar">
            <div className="panel-toolbar-title">
              <GlobalOutlined />
              中国宏观
            </div>
          </div>
          <div className="macro-chart-body macro-chart-body-single">
            <div>
              <div className="macro-chart-title">中国 CPI 同比</div>
              <LineChart
                points={seriesPoints(cn.cpi)}
                height={180}
                valueFormatter={(value) => `${Number(value).toFixed(1)}%`}
              />
            </div>
            <div>
              <div className="macro-chart-title">中国制造业 PMI</div>
              <LineChart
                points={seriesPoints(cn.pmi)}
                height={180}
                valueFormatter={(value) => Number(value).toFixed(1)}
              />
            </div>
          </div>
          <div className="macro-note">
            数据来自东方财富公开数据中心；VIX 使用 VIXY 作为代理，避免引入额外数据源。
          </div>
        </section>
      </div>
    </div>
  );
}
