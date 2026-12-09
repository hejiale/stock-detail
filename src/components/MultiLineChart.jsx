import { useLayoutEffect, useMemo, useRef, useState } from "react";

function setupCanvas(canvas, cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  return ctx;
}

/** 多标的趋势图；默认归一化到 100，也支持原值模式绘制指数涨跌幅。 */
export default function MultiLineChart({
  series = [],
  height = 300,
  normalize = true,
  baseline = null,
  valueFormatter = (value) => `${Number(value).toFixed(2)}`,
  axisFormatter = (value) => Number(value).toFixed(1),
  emptyText = "暂无对比数据"
}) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const [hover, setHover] = useState(null);

  const aligned = useMemo(() => {
    const dates = new Set();
    (series || []).forEach((item) => {
      (item.points || []).forEach((point) => {
        if (point?.label) dates.add(String(point.label));
      });
    });
    const labels = [...dates].sort();
    if (!labels.length) return { labels: [], rows: [] };

    const rows = (series || []).map((item) => {
      const byDate = new Map();
      (item.points || []).forEach((point) => {
        const value = Number(point.value);
        if (point?.label && Number.isFinite(value)) {
          byDate.set(String(point.label), value);
        }
      });
      let last = null;
      const values = labels.map((label) => {
        if (byDate.has(label)) last = byDate.get(label);
        return last;
      });
      const first = values.find((value) => Number.isFinite(value));
      return {
        ...item,
        values: values.map((value) =>
          Number.isFinite(value)
            ? normalize && first
              ? (value / first) * 100
              : value
            : null
        )
      };
    });
    return { labels, rows };
  }, [series, normalize]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return undefined;

    const draw = () => {
      const cssW = wrap.clientWidth || 600;
      const cssH = wrap.clientHeight || height;
      const ctx = setupCanvas(canvas, cssW, cssH);
      const { labels, rows } = aligned;
      if (!labels.length || !rows.length) return;

      const values = rows.flatMap((row) =>
        row.values.filter((value) => Number.isFinite(value))
      );
      if (!values.length) return;
      let min = Math.min(...values);
      let max = Math.max(...values);
      const span = max - min || 1;
      min -= span * 0.1;
      max += span * 0.1;

      const padL = 46;
      const padR = 52;
      const padT = 18;
      const padB = 26;
      const plotW = Math.max(10, cssW - padL - padR);
      const plotH = Math.max(10, cssH - padT - padB);
      const xAt = (index) =>
        padL + (labels.length === 1 ? plotW / 2 : (index / (labels.length - 1)) * plotW);
      const yAt = (value) => padT + ((max - value) / (max - min)) * plotH;

      ctx.font = "10px -apple-system, 'Segoe UI', sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (let i = 0; i <= 4; i += 1) {
        const y = padT + (plotH / 4) * i;
        const value = max - ((max - min) / 4) * i;
        ctx.strokeStyle = "rgba(148,163,184,0.09)";
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillStyle = "rgba(139,155,180,0.75)";
        ctx.fillText(axisFormatter(value), padL - 8, y);
      }

      const baselineValue =
        baseline != null ? Number(baseline) : normalize ? 100 : null;
      if (baselineValue != null && min <= baselineValue && max >= baselineValue) {
        const y = yAt(baselineValue);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "rgba(148,163,184,0.35)";
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.restore();
      }

      if (hover != null && labels[hover] != null) {
        const hx = xAt(hover);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = "rgba(232,238,248,0.32)";
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + plotH);
        ctx.stroke();
        ctx.restore();
      }

      rows.forEach((row) => {
        ctx.beginPath();
        let started = false;
        row.values.forEach((value, index) => {
          if (!Number.isFinite(value)) return;
          const x = xAt(index);
          const y = yAt(value);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        });
        if (!started) return;
        ctx.strokeStyle = row.color || "#4c9dff";
        ctx.lineWidth = 1.9;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke();

        const lastIndex = row.values.reduce(
          (last, value, index) => (Number.isFinite(value) ? index : last),
          -1
        );
        if (lastIndex >= 0) {
          const x = xAt(lastIndex);
          const y = yAt(row.values[lastIndex]);
          ctx.beginPath();
          ctx.arc(x, y, 3, 0, Math.PI * 2);
          ctx.fillStyle = row.color || "#4c9dff";
          ctx.fill();
          ctx.fillStyle = row.color || "#4c9dff";
          ctx.textAlign = "left";
          ctx.fillText(
            valueFormatter(row.values[lastIndex]),
            padL + plotW + 8,
            y
          );
        }
      });

      if (hover != null) {
        rows.forEach((row) => {
          const value = row.values[hover];
          if (!Number.isFinite(value)) return;
          const x = xAt(hover);
          const y = yAt(value);
          ctx.beginPath();
          ctx.arc(x, y, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = row.color || "#4c9dff";
          ctx.fill();
          ctx.strokeStyle = "#0b121c";
          ctx.lineWidth = 2;
          ctx.stroke();
        });
      }

      ctx.fillStyle = "rgba(139,155,180,0.72)";
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText(labels[0], padL, cssH - 17);
      ctx.textAlign = "right";
      ctx.fillText(labels[labels.length - 1], padL + plotW, cssH - 17);
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [aligned, height, valueFormatter, axisFormatter, baseline, normalize, hover]);

  const onMouseMove = (event) => {
    const wrap = wrapRef.current;
    const labels = aligned.labels;
    if (!wrap || !labels.length) return;
    const rect = wrap.getBoundingClientRect();
    const padL = 46;
    const padR = 52;
    const plotW = Math.max(10, rect.width - padL - padR);
    const x = Math.min(Math.max(event.clientX - rect.left, padL), padL + plotW);
    const index = Math.round(((x - padL) / plotW) * (labels.length - 1));
    setHover(Math.min(Math.max(index, 0), labels.length - 1));
  };

  const hoverLabel = hover != null ? aligned.labels[hover] : null;
  const hoverRows =
    hover == null
      ? []
      : aligned.rows
          .map((row) => ({
            name: row.name,
            color: row.color,
            value: row.values[hover]
          }))
          .filter((row) => Number.isFinite(row.value));

  return (
    <div
      ref={wrapRef}
      className="chart-wrap multi-line-wrap"
      style={{ height }}
      onMouseMove={onMouseMove}
      onMouseLeave={() => setHover(null)}
    >
      <canvas ref={canvasRef} />
      {hoverLabel != null ? (
        <div className="chart-tooltip multi-line-tooltip">
          <span className="multi-line-tooltip-time">{hoverLabel}</span>
          {hoverRows.map((row, index) => (
            <span
              className="multi-line-tooltip-row"
              key={`${row.name || "series"}-${index}`}
            >
              <i style={{ background: row.color || "#4c9dff" }} />
              <span>{row.name || "指数"}</span>
              <b>{valueFormatter(row.value)}</b>
            </span>
          ))}
        </div>
      ) : null}
      {!aligned.labels.length ? (
        <div className="chart-empty">{emptyText}</div>
      ) : null}
    </div>
  );
}
