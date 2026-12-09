import { useState } from "react";
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Statistic,
  Table,
  Tabs,
  Tag
} from "antd";
import {
  CalculatorOutlined,
  FundOutlined,
  PercentageOutlined,
  ReloadOutlined,
  SwapOutlined
} from "@ant-design/icons";
import { LineChart } from "../components/Charts";
import {
  calcConvertible,
  calcFundFee,
  calcRebalance,
  futureValue,
  simulateFundDca
} from "../lib/calc";
import { formatPct, marketApi, toneOf } from "../lib/market";

function Money({ value }) {
  return Number(value || 0).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function ToolStats({ items }) {
  return (
    <div className="tool-stats">
      {items.map((item) => (
        <div className="tool-stat" key={item.label}>
          <span>{item.label}</span>
          <b className={item.tone || ""}>{item.value}</b>
          {item.sub ? <em>{item.sub}</em> : null}
        </div>
      ))}
    </div>
  );
}

function FundDcaTool() {
  const [code, setCode] = useState("161725");
  const [monthly, setMonthly] = useState(1000);
  const [years, setYears] = useState(3);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const run = async () => {
    const fundCode = String(code || "").replace(/\D/g, "").slice(-6);
    if (!fundCode) {
      setError("请输入 6 位基金代码");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const detail = await marketApi().loadFundDetail(fundCode);
      const chart = (detail?.chart || []).filter((row) => row?.date && Number(row.nav) > 0);
      const dca = simulateFundDca({ chart, monthly, years });
      if (!dca.months) throw new Error("这只基金没有足够的历史净值");
      setResult({ ...dca, name: detail.basic?.name || fundCode, fundCode });
    } catch (err) {
      setResult(null);
      setError(err?.message || "定投回测失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tool-body">
      <div className="tool-form">
        <label>
          基金代码
          <Input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="如 161725"
          />
        </label>
        <label>
          每月投入
          <InputNumber
            value={monthly}
            onChange={setMonthly}
            min={1}
            addonAfter="元"
            style={{ width: "100%" }}
          />
        </label>
        <label>
          回测年限
          <InputNumber
            value={years}
            onChange={setYears}
            min={1}
            max={10}
            addonAfter="年"
            style={{ width: "100%" }}
          />
        </label>
        <Button type="primary" icon={<FundOutlined />} loading={loading} onClick={run}>
          开始回测
        </Button>
      </div>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {result ? (
        <>
          <div className="tool-result-head">
            <div>
              <b>{result.name}</b>
              <span>
                {result.fundCode} · 最近净值 {result.lastNav?.toFixed(4)}（{result.lastDate}）
              </span>
            </div>
            <Tag>{result.months} 期定投</Tag>
          </div>
          <ToolStats
            items={[
              { label: "累计投入", value: `¥${Money(result.invested)}` },
              { label: "期末市值", value: `¥${Money(result.value)}` },
              {
                label: "累计收益",
                value: `¥${Money(result.profit)}`,
                tone: toneOf(result.profit)
              },
              {
                label: "收益率",
                value: formatPct(result.returnPct),
                tone: toneOf(result.returnPct)
              },
              {
                label: "组合最大回撤",
                value: formatPct(result.maxDrawdown),
                tone: "down"
              }
            ]}
          />
          <LineChart
            points={result.points.map((point) => ({
              label: point.label,
              value: point.value
            }))}
            height={260}
            valueFormatter={(value) => `¥${Money(value)}`}
          />
        </>
      ) : null}
    </div>
  );
}

function CompoundTool() {
  const [form, setForm] = useState({
    principal: 100000,
    monthly: 2000,
    annualRate: 8,
    years: 10
  });
  const result = futureValue(form);
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="tool-body">
      <div className="tool-form">
        <label>
          初始本金
          <InputNumber
            value={form.principal}
            onChange={(value) => update("principal", value)}
            min={0}
            addonAfter="元"
            style={{ width: "100%" }}
          />
        </label>
        <label>
          每月追加
          <InputNumber
            value={form.monthly}
            onChange={(value) => update("monthly", value)}
            min={0}
            addonAfter="元"
            style={{ width: "100%" }}
          />
        </label>
        <label>
          年化收益率
          <InputNumber
            value={form.annualRate}
            onChange={(value) => update("annualRate", value)}
            min={-100}
            step={0.5}
            addonAfter="%"
            style={{ width: "100%" }}
          />
        </label>
        <label>
          投资年限
          <InputNumber
            value={form.years}
            onChange={(value) => update("years", value)}
            min={1}
            max={50}
            addonAfter="年"
            style={{ width: "100%" }}
          />
        </label>
      </div>
      <ToolStats
        items={[
          { label: "累计投入", value: `¥${Money(result.invested)}` },
          { label: "期末资产", value: `¥${Money(result.value)}` },
          {
            label: "累计收益",
            value: `¥${Money(result.profit)}`,
            tone: toneOf(result.profit)
          },
          {
            label: "总收益率",
            value: formatPct(result.returnPct),
            tone: toneOf(result.returnPct)
          },
          { label: "投资月数", value: `${result.months} 个月` }
        ]}
      />
      <Alert
        type="info"
        showIcon
        message="按月复利、每月末追加投入，未考虑税费和申赎费用。"
      />
    </div>
  );
}

function FeeTool() {
  const [form, setForm] = useState({
    amount: 10000,
    subscribeRate: 1.5,
    redeemRate: 0.5,
    salesServiceRate: 0,
    holdingDays: 30,
    annualReturn: 0
  });
  const result = calcFundFee(form);
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="tool-body">
      <div className="tool-form">
        {[
          ["amount", "申购金额（元）", 0, "元"],
          ["subscribeRate", "申购费率", 0, "%"],
          ["redeemRate", "赎回费率", 0, "%"],
          ["salesServiceRate", "销售服务费/年", 0, "%"],
          ["holdingDays", "持有天数", 0, "天"],
          ["annualReturn", "持有期涨跌", -100, "%"]
        ].map(([key, label, min, unit]) => (
          <label key={key}>
            {label}
            <InputNumber
              value={form[key]}
              onChange={(value) => update(key, value)}
              min={min}
              step={key === "holdingDays" ? 1 : 0.1}
              addonAfter={unit}
              style={{ width: "100%" }}
            />
          </label>
        ))}
      </div>
      <ToolStats
        items={[
          { label: "申购费", value: `¥${Money(result.subscriptionFee)}` },
          { label: "赎回费", value: `¥${Money(result.redemptionFee)}` },
          { label: "销售服务费", value: `¥${Money(result.salesServiceFee)}` },
          { label: "到账金额", value: `¥${Money(result.received)}` },
          {
            label: "净收益",
            value: `¥${Money(result.profit)}`,
            tone: toneOf(result.profit),
            sub: formatPct(result.returnPct)
          }
        ]}
      />
    </div>
  );
}

function ConvertibleTool() {
  const [form, setForm] = useState({
    conversionPrice: 10,
    stockPrice: 12,
    bondPrice: 120,
    remainingYears: 3,
    couponRate: 1.5
  });
  const result = calcConvertible(form);
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="tool-body">
      <div className="tool-form">
        {[
          ["conversionPrice", "转股价"],
          ["stockPrice", "正股价格"],
          ["bondPrice", "可转债价格"],
          ["remainingYears", "剩余年限"],
          ["couponRate", "票面利率 %"]
        ].map(([key, label]) => (
          <label key={key}>
            {label}
            <InputNumber
              value={form[key]}
              onChange={(value) => update(key, value)}
              min={0}
              step={0.01}
              style={{ width: "100%" }}
            />
          </label>
        ))}
      </div>
      <ToolStats
        items={[
          { label: "转股价值", value: result.conversionValue.toFixed(2) },
          {
            label: "转股溢价率",
            value: formatPct(result.premium),
            tone: toneOf(result.premium)
          },
          { label: "双低值", value: result.doubleLow == null ? "--" : result.doubleLow.toFixed(2) },
          { label: "剩余票息", value: result.totalCoupon.toFixed(2) },
          {
            label: "粗略到期收益率",
            value: formatPct(result.ytm),
            tone: toneOf(result.ytm)
          }
        ]}
      />
      <Alert
        type="info"
        showIcon
        message="双低值 = 转债价格 + 转股溢价率；到期收益率用简化的单利口径，仅用于快速比较。"
      />
    </div>
  );
}

function RebalanceTool() {
  const [total, setTotal] = useState(100000);
  const [rows, setRows] = useState([
    { name: "A股", weight: 40, current: 42000 },
    { name: "美股", weight: 30, current: 28000 },
    { name: "债券", weight: 20, current: 21000 },
    { name: "现金", weight: 10, current: 9000 }
  ]);
  const result = calcRebalance({ total, targets: rows, current: rows.map((row) => row.current) });

  const updateRow = (index, key, value) => {
    setRows((prev) =>
      prev.map((row, rowIndex) => (rowIndex === index ? { ...row, [key]: value } : row))
    );
  };

  const columns = [
    { title: "资产", dataIndex: "name" },
    {
      title: "目标权重",
      dataIndex: "weight",
      align: "right",
      render: (value, row, index) => (
        <InputNumber
          value={value}
          onChange={(next) => updateRow(index, "weight", next)}
          min={0}
          max={100}
          addonAfter="%"
          size="small"
        />
      )
    },
    {
      title: "当前市值",
      dataIndex: "current",
      align: "right",
      render: (value, row, index) => (
        <InputNumber
          value={value}
          onChange={(next) => updateRow(index, "current", next)}
          min={0}
          addonAfter="元"
          size="small"
        />
      )
    },
    {
      title: "目标市值",
      dataIndex: "target",
      align: "right",
      render: (value) => <span className="num">¥{Money(value)}</span>
    },
    {
      title: "操作",
      dataIndex: "action",
      align: "right",
      render: (value) => (
        <span className={toneOf(value)}>
          {Number(value) >= 0 ? "买入 " : "卖出 "}
          ¥{Money(Math.abs(Number(value) || 0))}
        </span>
      )
    }
  ];

  return (
    <div className="tool-body">
      <div className="tool-form tool-form-inline">
        <label>
          组合总市值
          <InputNumber
            value={total}
            onChange={setTotal}
            min={0}
            addonAfter="元"
            style={{ width: 220 }}
          />
        </label>
      </div>
      <Table
        className="app-table"
        rowKey="name"
        dataSource={result}
        columns={columns}
        pagination={false}
        scroll={{ x: 720 }}
      />
      <Alert
        type="info"
        showIcon
        message="目标市值 = 组合总市值 × 目标权重；正数为建议买入，负数为建议卖出。"
      />
    </div>
  );
}

export default function ToolsPage() {
  return (
    <div className="page-wrap">
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            计算工具
            <Tag>TOOLS</Tag>
          </h1>
          <div className="page-sub">
            <span>定投回测、复利、基金费用、可转债、再平衡</span>
            <span>所有计算在浏览器本地完成</span>
          </div>
        </div>
      </div>
      <Card className="tool-card" bordered={false}>
        <Tabs
          className="app-tabs"
          items={[
            {
              key: "fund",
              label: (
                <span>
                  <FundOutlined /> 基金定投回测
                </span>
              ),
              children: <FundDcaTool />
            },
            {
              key: "compound",
              label: (
                <span>
                  <CalculatorOutlined /> 复利计算
                </span>
              ),
              children: <CompoundTool />
            },
            {
              key: "fee",
              label: (
                <span>
                  <PercentageOutlined /> 基金费用
                </span>
              ),
              children: <FeeTool />
            },
            {
              key: "convertible",
              label: (
                <span>
                  <SwapOutlined /> 可转债
                </span>
              ),
              children: <ConvertibleTool />
            },
            {
              key: "rebalance",
              label: (
                <span>
                  <ReloadOutlined /> 再平衡
                </span>
              ),
              children: <RebalanceTool />
            }
          ]}
        />
      </Card>
    </div>
  );
}
