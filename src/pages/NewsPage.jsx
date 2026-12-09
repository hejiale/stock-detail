import { useEffect, useMemo, useState } from "react";
import { Button, Empty, Input, Table, Tabs, Tag } from "antd";
import {
  BellOutlined,
  CalendarOutlined,
  FileTextOutlined,
  ReloadOutlined,
  SearchOutlined
} from "@ant-design/icons";
import { fetchExtra, clearExtraCache } from "../lib/extraData";

function LinkTitle({ title, url }) {
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {title}
    </a>
  ) : (
    <span>{title}</span>
  );
}

export default function NewsPage() {
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [newsData, setNewsData] = useState({ news: [], announcements: [] });
  const [calendar, setCalendar] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    const code = /^\d{5,6}$/.test(activeQuery) ? activeQuery : "";
    Promise.allSettled([
      fetchExtra(
        "news",
        code ? { code, limit: 30 } : { keyword: activeQuery || "A股", limit: 30 },
        { force: version > 0 }
      ),
      fetchExtra("calendar", {}, { force: version > 0 })
    ]).then((results) => {
      if (!alive) return;
      if (results[0].status === "fulfilled") {
        setNewsData(results[0].value);
      } else {
        setNewsData({ news: [], announcements: [] });
        setError(results[0].reason?.message || "新闻加载失败");
      }
      setCalendar(results[1].status === "fulfilled" ? results[1].value : null);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [activeQuery, version]);

  const counts = useMemo(
    () => ({
      news: newsData.news?.length || 0,
      announcements: newsData.announcements?.length || 0,
      earnings: calendar?.earnings?.length || 0,
      ipo: calendar?.ipo?.length || 0,
      dividends: calendar?.dividends?.length || 0
    }),
    [newsData, calendar]
  );

  const refresh = () => {
    clearExtraCache();
    setVersion((value) => value + 1);
  };

  const search = (value) => {
    setActiveQuery(String(value || "").trim());
    setVersion((current) => current + 1);
  };

  const newsItems = (
    <div className="news-list">
      {newsData.news?.length ? (
        newsData.news.map((item) => (
          <article className="news-item" key={item.id}>
            <div className="news-item-main">
              <LinkTitle title={item.title} url={item.url} />
              <p>{item.summary}</p>
              <div className="news-meta">
                <Tag>{item.media}</Tag>
                <span>{item.date}</span>
              </div>
            </div>
          </article>
        ))
      ) : (
        <Empty description={error || "暂无新闻"} />
      )}
    </div>
  );

  const announcementItems = (
    <div className="news-list">
      {newsData.announcements?.length ? (
        newsData.announcements.map((item) => (
          <article className="news-item" key={item.id}>
            <div className="news-item-main">
              <LinkTitle title={item.title} url={item.url} />
              <div className="news-meta">
                {item.stockCode ? <Tag>{item.stockCode}</Tag> : null}
                {item.stockName ? <span>{item.stockName}</span> : null}
                {item.type ? <span>{item.type}</span> : null}
                <span>{item.date}</span>
              </div>
            </div>
          </article>
        ))
      ) : (
        <Empty description={error || "暂无公告"} />
      )}
    </div>
  );

  const calendarTable = (rows, columns, emptyText) => (
    <Table
      className="app-table"
      rowKey={(row, index) => `${row.code || row.name || ""}-${index}`}
      loading={loading}
      dataSource={rows || []}
      columns={columns}
      pagination={{ pageSize: 20, showSizeChanger: false }}
      scroll={{ x: 720 }}
      locale={{ emptyText: <Empty description={emptyText} /> }}
    />
  );

  return (
    <div className="page-wrap">
      <div className="page-head">
        <div className="page-head-main">
          <h1 className="page-title">
            新闻 / 公告 / 日历
            <Tag>NEWS</Tag>
          </h1>
          <div className="page-sub">
            <span>市场新闻、个股公告与财经日历</span>
            <span>财报预约、IPO、分红送配</span>
          </div>
        </div>
        <div className="page-head-actions">
          <Input.Search
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onSearch={search}
            enterButton={<SearchOutlined />}
            placeholder="股票代码或关键词"
            style={{ width: 260 }}
          />
          <Button icon={<ReloadOutlined />} loading={loading} onClick={refresh}>
            刷新
          </Button>
        </div>
      </div>

      <div className="news-summary">
        <span>
          <BellOutlined /> 新闻 {counts.news}
        </span>
        <span>
          <FileTextOutlined /> 公告 {counts.announcements}
        </span>
        <span>
          <CalendarOutlined /> 财报 {counts.earnings}
        </span>
        <span>IPO {counts.ipo}</span>
        <span>分红 {counts.dividends}</span>
      </div>

      <div className="panel-card news-panel">
        <Tabs
          className="app-tabs"
          items={[
            {
              key: "news",
              label: `新闻 ${counts.news}`,
              children: newsItems
            },
            {
              key: "announcements",
              label: `公告 ${counts.announcements}`,
              children: announcementItems
            },
            {
              key: "earnings",
              label: `财报披露 ${counts.earnings}`,
              children: calendarTable(
                calendar?.earnings,
                [
                  { title: "代码", dataIndex: "code", width: 100 },
                  { title: "名称", dataIndex: "name", width: 140 },
                  { title: "报告期", dataIndex: "reportDate", width: 110 },
                  { title: "预约日期", dataIndex: "appointDate", width: 110 },
                  { title: "变更日期", dataIndex: "changeDate", width: 110 },
                  { title: "实际披露", dataIndex: "actualDate", width: 110 }
                ],
                "暂无财报预约数据"
              )
            },
            {
              key: "ipo",
              label: `IPO 日历 ${counts.ipo}`,
              children: calendarTable(
                calendar?.ipo,
                [
                  { title: "代码", dataIndex: "code", width: 100 },
                  { title: "名称", dataIndex: "name", width: 140 },
                  { title: "申购代码", dataIndex: "applyCode", width: 110 },
                  { title: "申购日期", dataIndex: "applyDate", width: 110 },
                  { title: "上市日期", dataIndex: "listingDate", width: 110 },
                  { title: "市场", dataIndex: "market", width: 120 },
                  {
                    title: "发行价",
                    dataIndex: "issuePrice",
                    align: "right",
                    width: 90,
                    render: (value) => <span className="num">{value == null ? "--" : Number(value).toFixed(2)}</span>
                  }
                ],
                "暂无 IPO 日历"
              )
            },
            {
              key: "dividends",
              label: `分红送配 ${counts.dividends}`,
              children: calendarTable(
                calendar?.dividends,
                [
                  { title: "代码", dataIndex: "code", width: 100 },
                  { title: "名称", dataIndex: "name", width: 140 },
                  { title: "方案", dataIndex: "plan", width: 260 },
                  { title: "公告日期", dataIndex: "noticeDate", width: 110 },
                  { title: "股权登记", dataIndex: "recordDate", width: 110 },
                  { title: "除权除息", dataIndex: "exDate", width: 110 }
                ],
                "暂无分红送配数据"
              )
            }
          ]}
        />
      </div>
    </div>
  );
}
