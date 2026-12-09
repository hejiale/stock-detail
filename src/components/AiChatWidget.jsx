import { useEffect, useMemo, useRef, useState } from "react";
import { App as AntApp, Button, Input, Tooltip } from "antd";
import {
  CloseOutlined,
  CopyOutlined,
  LineChartOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import {
  AGENT_LABELS,
  AI_MODEL_LABEL,
  WATCHLIST_INTENT_RE,
  createWelcomeMessage,
  nowClock
} from "../lib/aiChat";
import {
  clearWatchlistContextCache,
  getWatchlistSnapshot,
  loadWatchlistContext
} from "../lib/watchlistContext";

const FAB_SIZE = 56;
const EDGE = 14;
const RIGHT_MARGIN = 24;
const PANEL_WIDTH = 396;
const PANEL_HEIGHT = 620;
const POS_KEY = "wf-ai-fab-pos";
const HINT_KEY = "wf-ai-hint-seen";

function rightX(width) {
  return Math.max(EDGE, width - FAB_SIZE - RIGHT_MARGIN);
}

function defaultPos(width, height) {
  return {
    x: rightX(width),
    y: Math.round(height * 0.52)
  };
}

function clampPos(pos, width, height) {
  const maxX = Math.max(EDGE, width - FAB_SIZE - EDGE);
  const maxY = Math.max(EDGE, height - FAB_SIZE - EDGE);
  return {
    x: Math.min(Math.max(pos.x, EDGE), maxX),
    y: Math.min(Math.max(pos.y, EDGE), maxY)
  };
}

/** 始终吸附在右边缘，只保留纵向位置 */
function dockPos(pos, width, height) {
  return {
    x: rightX(width),
    y: clampPos(pos, width, height).y
  };
}

function readStoredPos() {
  try {
    const raw = window.localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.x === "number" && typeof parsed?.y === "number") {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function storePos(pos) {
  try {
    window.localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* 隐私模式下 localStorage 不可用时忽略 */
  }
}

function readHintSeen() {
  try {
    return window.localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function TypewriterBubble({ text, animate, onGrow }) {
  const [visible, setVisible] = useState(() => (animate ? "" : text));
  const growRef = useRef(onGrow);
  growRef.current = onGrow;

  useEffect(() => {
    if (!animate) {
      setVisible(text);
      return undefined;
    }

    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)"
    )?.matches;
    if (reduced) {
      setVisible(text);
      const frame = requestAnimationFrame(() => growRef.current?.());
      return () => cancelAnimationFrame(frame);
    }

    let index = 0;
    let timer = null;
    setVisible("");
    const chars = Array.from(text);
    const step = Math.max(1, Math.ceil(chars.length / 200));
    timer = setInterval(() => {
      index = Math.min(chars.length, index + step);
      setVisible(chars.slice(0, index).join(""));
      if (index >= chars.length) {
        clearInterval(timer);
        timer = null;
      }
    }, 18);

    return () => {
      if (timer) clearInterval(timer);
    };
  }, [text, animate]);

  useEffect(() => {
    if (visible) growRef.current?.();
  }, [visible]);

  return (
    <>
      {visible}
      {animate && visible.length < text.length ? (
        <span className="ai-caret" aria-hidden="true" />
      ) : null}
    </>
  );
}

export default function AiChatWidget({
  pageTitle,
  pageKey,
  activeStock = null,
  activeFund = null
}) {
  const { message } = AntApp.useApp();
  const watchPage = String(pageKey || "").startsWith("watch:");

  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight
  }));
  const [pos, setPos] = useState(() => {
    const stored = readStoredPos();
    return dockPos(
      stored || defaultPos(window.innerWidth, window.innerHeight),
      window.innerWidth,
      window.innerHeight
    );
  });
  const [dragging, setDragging] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const [open, setOpen] = useState(false);
  const [hintVisible, setHintVisible] = useState(() => !readHintSeen());

  const [messages, setMessages] = useState(() => [createWelcomeMessage()]);
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [phase, setPhase] = useState("idle");
  const [watchSummary, setWatchSummary] = useState(() => ({
    stocks: 0,
    funds: 0,
    byType: {}
  }));
  const [modelLabel, setModelLabel] = useState(AI_MODEL_LABEL);

  const posRef = useRef(pos);
  const dragRef = useRef(null);
  const requestRef = useRef(null);
  const snapTimer = useRef(null);
  const seqRef = useRef(0);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const scrollTickRef = useRef(0);

  const isMobile = viewport.w < 640;

  const scrollToBottom = () => {
    const now = Date.now();
    if (now - scrollTickRef.current < 60) return;
    scrollTickRef.current = now;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const applyPos = (next) => {
    posRef.current = next;
    setPos(next);
  };

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setViewport({ w, h });
      applyPos(dockPos(posRef.current, w, h));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 240);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!hintVisible) return undefined;
    const timer = setTimeout(() => setHintVisible(false), 9000);
    return () => clearTimeout(timer);
  }, [hintVisible]);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    fetch("/api/ai/model", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (alive && data?.model?.name) {
          setModelLabel(String(data.model.name));
        }
      })
      .catch(() => {
        /* 静态部署没有后端时保留默认文案 */
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    getWatchlistSnapshot()
      .then((snapshot) => {
        if (!alive) return;
        setWatchSummary(snapshot);
        setMessages((prev) =>
          prev.length === 1 && prev[0].welcome
            ? [createWelcomeMessage(snapshot)]
            : prev
        );
      })
      .catch(() => {
        /* 本地存储不可用时保持空自选 */
      });
    return () => {
      alive = false;
    };
  }, [open]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return undefined;
    const frame = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, typing, open]);

  useEffect(
    () => () => {
      if (requestRef.current) {
        const controller = requestRef.current;
        requestRef.current = null;
        controller.abort();
      }
      if (snapTimer.current) clearTimeout(snapTimer.current);
      document.body.style.userSelect = "";
    },
    []
  );

  const stopSnap = () => {
    if (snapTimer.current) {
      clearTimeout(snapTimer.current);
      snapTimer.current = null;
    }
    setSnapping(false);
  };

  const snapToRight = () => {
    const docked = dockPos(posRef.current, window.innerWidth, window.innerHeight);
    storePos(docked);
    const shouldAnimate = Math.abs(docked.x - posRef.current.x) > 0.5;
    applyPos(docked);
    if (!shouldAnimate) return;
    setSnapping(true);
    if (snapTimer.current) clearTimeout(snapTimer.current);
    snapTimer.current = setTimeout(() => {
      setSnapping(false);
      snapTimer.current = null;
    }, 320);
  };

  const dismissHint = () => {
    setHintVisible(false);
    try {
      window.localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* 忽略存储异常 */
    }
  };

  const openPanel = () => {
    clearWatchlistContextCache();
    dismissHint();
    setOpen(true);
  };

  const closePanel = () => setOpen(false);

  const togglePanel = () => {
    if (open) {
      closePanel();
    } else {
      openPanel();
    }
  };

  const onFabPointerDown = (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    stopSnap();
    const origin = posRef.current;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      moved: false,
      pointerId: event.pointerId
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    document.body.style.userSelect = "none";
  };

  const onFabPointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      drag.moved = true;
      dismissHint();
      if (open) setOpen(false);
    }
    if (!drag.moved) return;
    applyPos(
      clampPos(
        { x: drag.originX + dx, y: drag.originY + dy },
        window.innerWidth,
        window.innerHeight
      )
    );
  };

  const releaseDrag = (event, allowToggle) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setDragging(false);
    document.body.style.userSelect = "";
    if (event.currentTarget.hasPointerCapture?.(drag.pointerId)) {
      event.currentTarget.releasePointerCapture(drag.pointerId);
    }
    if (drag.moved) {
      snapToRight();
      return;
    }
    if (allowToggle) togglePanel();
  };

  const onFabKeyDown = (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      togglePanel();
    }
  };

  const nextId = () => {
    seqRef.current += 1;
    return `msg-${Date.now()}-${seqRef.current}`;
  };

  const sendText = async (raw) => {
    const text = String(raw ?? input).trim();
    if (!text || typing || requestRef.current) return;

    const userMessage = {
      id: nextId(),
      role: "user",
      content: text,
      time: nowClock()
    };
    const history = [...messages, userMessage]
      .filter(
        (item) =>
          !item.welcome &&
          !item.error &&
          (item.role === "user" || item.role === "assistant")
      )
      .map((item) => ({ role: item.role, content: item.content }));

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setTyping(true);
    // 自选数据只在可能用到时采集，避免每条消息都拉一次行情
    const needsWatchlist = watchPage || WATCHLIST_INTENT_RE.test(text);
    setPhase(needsWatchlist ? "collecting" : "thinking");

    const controller = new AbortController();
    requestRef.current = controller;
    let timer = null;
    let assistantId = null;

    try {
      let watchlist = null;
      if (needsWatchlist) {
        watchlist = await loadWatchlistContext();
        if (requestRef.current !== controller) return;
        if (watchlist?.counts) {
          setWatchSummary({
            stocks: watchlist.counts.stocks,
            funds: watchlist.counts.funds,
            byType: watchlist.counts.byType || {},
            updatedAt: watchlist.updatedAt || ""
          });
        }
        setPhase("thinking");
      }

      timer = setTimeout(() => controller.abort(), 100000);
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json"
        },
        body: JSON.stringify({
          messages: history,
          page: pageTitle || "",
          watchlist,
          stream: true,
          stock: activeStock
            ? {
                code: activeStock.code || "",
                name: activeStock.name || "",
                market:
                  activeStock.market != null ? Number(activeStock.market) : null
              }
            : null,
          fund: activeFund
            ? {
                code: activeFund.code || "",
                name: activeFund.name || ""
              }
            : null
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        if (response.status === 404) {
          throw new Error(
            "AI 接口未部署（404），请确认 Vercel 已部署 api/ai/chat"
          );
        }
        throw new Error(data?.error || `AI 服务返回 ${response.status}`);
      }

      const contentType = String(response.headers.get("content-type") || "");
      if (!contentType.includes("text/event-stream")) {
        const data = await response.json().catch(() => null);
        const reply = String(data?.reply || "").trim();
        if (!reply) throw new Error("AI 服务返回内容为空");
        if (requestRef.current !== controller) return;

        if (data?.model?.name) setModelLabel(String(data.model.name));
        setMessages((prev) => [
          ...prev,
          {
            id: nextId(),
            role: "assistant",
            content: reply,
            time: nowClock(),
            animate: true,
            market: data?.marketData || null,
            agentName: data?.agentLabel || AGENT_LABELS[data?.agent] || AGENT_LABELS.general
          }
        ]);
        return;
      }

      assistantId = nextId();
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: "assistant",
          content: "",
          time: nowClock(),
          animate: false,
          streaming: true,
          agentName: AGENT_LABELS.general
        }
      ]);

      const updateAssistant = (patch) => {
        setMessages((prev) =>
          prev.map((item) =>
            item.id === assistantId ? { ...item, ...patch } : item
          )
        );
      };

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let full = "";
      let streamError = "";

      const handleEvent = (event, payload) => {
        if (event === "meta") {
          if (payload?.model?.name) setModelLabel(String(payload.model.name));
          updateAssistant({
            market: payload?.marketData || null,
            agentName:
              payload?.agentLabel ||
              AGENT_LABELS[payload?.agent] ||
              AGENT_LABELS.general
          });
          return;
        }
        if (event === "delta") {
          const text = String(payload?.text || "");
          if (!text) return;
          full += text;
          updateAssistant({ content: full, streaming: true });
          return;
        }
        if (event === "error") {
          streamError = String(payload?.error || "AI 流式返回失败");
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let split = buffer.indexOf("\n\n");
        while (split >= 0) {
          const block = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          let event = "message";
          const dataLines = [];
          block.split(/\r?\n/).forEach((line) => {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          });
          if (dataLines.length) {
            let payload = null;
            try {
              payload = JSON.parse(dataLines.join("\n"));
            } catch {
              payload = null;
            }
            handleEvent(event, payload);
          }
          split = buffer.indexOf("\n\n");
        }
      }

      if (requestRef.current !== controller) return;
      if (streamError) throw new Error(streamError);
      if (!full.trim()) throw new Error("AI 服务返回内容为空");
      updateAssistant({ streaming: false, animate: false });
    } catch (error) {
      if (requestRef.current !== controller) return;
      const raw = String(error?.message || "");
      const reason = controller.signal.aborted
        ? "请求超时，请稍后重试"
        : error?.name === "TypeError" ||
            /failed to fetch|networkerror|load failed/i.test(raw)
          ? "无法连接本地 AI 服务，请确认 npm run dev 或 node serve.mjs 正在运行"
          : raw || "AI 服务暂时不可用，请稍后重试";
      if (assistantId) {
        setMessages((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? {
                  ...item,
                  content: `抱歉，${reason}`,
                  error: true,
                  streaming: false,
                  animate: false
                }
              : item
          )
        );
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: nextId(),
            role: "assistant",
            content: `抱歉，${reason}`,
            time: nowClock(),
            error: true
          }
        ]);
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (requestRef.current === controller) {
        requestRef.current = null;
        setTyping(false);
        setPhase("idle");
      }
      if (assistantId) {
        setMessages((prev) =>
          prev.map((item) =>
            item.id === assistantId && item.streaming
              ? { ...item, streaming: false }
              : item
          )
        );
      }
    }
  };
  const resetChat = () => {
    if (requestRef.current) {
      const controller = requestRef.current;
      requestRef.current = null;
      controller.abort();
    }
    setTyping(false);
    setPhase("idle");
    setInput("");
    setMessages([createWelcomeMessage(watchSummary)]);
  };

  const copyMessage = async (content) => {
    try {
      await navigator.clipboard.writeText(content);
      message.success("已复制");
    } catch {
      message.error("复制失败，请手动选择文本");
    }
  };

  const panelStyle = useMemo(() => {
    if (isMobile) return undefined;
    const width = Math.min(PANEL_WIDTH, viewport.w - EDGE * 2);
    const height = Math.min(PANEL_HEIGHT, viewport.h - EDGE * 2);
    const gap = 14;
    let left = pos.x - width - gap;
    if (left < EDGE) left = pos.x + FAB_SIZE + gap;
    left = Math.min(Math.max(left, EDGE), viewport.w - width - EDGE);
    const preferredTop = pos.y + FAB_SIZE / 2 - height + 46;
    const top = Math.min(Math.max(preferredTop, EDGE), viewport.h - height - EDGE);
    return { left, top, width, height };
  }, [isMobile, pos, viewport]);

  const hintStyle = useMemo(() => {
    if (isMobile) return undefined;
    const width = 178;
    const height = 54;
    const left = pos.x > width + 40 ? pos.x - width - 14 : pos.x + FAB_SIZE + 14;
    const top = Math.min(
      Math.max(pos.y + FAB_SIZE / 2 - height / 2, EDGE),
      viewport.h - height - EDGE
    );
    return { left, top, width };
  }, [isMobile, pos, viewport]);

  const canSend = !!input.trim() && !typing;

  return (
    <>
      {hintVisible && !open && !dragging && !isMobile ? (
        <button
          type="button"
          className="ai-hint"
          style={hintStyle}
          onClick={openPanel}
        >
          <span className="ai-hint-title">AI 投研助手</span>
          <span className="ai-hint-sub">按住拖动 · 点我提问</span>
        </button>
      ) : null}

      <button
        type="button"
        className="ai-fab"
        style={{ left: pos.x, top: pos.y }}
        aria-label={open ? "收起 AI 投研助手" : "打开 AI 投研助手"}
        aria-expanded={open}
        data-open={open ? "true" : "false"}
        data-dragging={dragging ? "true" : "false"}
        data-snapping={snapping ? "true" : "false"}
        onPointerDown={onFabPointerDown}
        onPointerMove={onFabPointerMove}
        onPointerUp={(event) => releaseDrag(event, true)}
        onPointerCancel={(event) => releaseDrag(event, false)}
        onKeyDown={onFabKeyDown}
      >
        <span className="ai-fab-halo" aria-hidden="true" />
        <span className="ai-fab-icon" aria-hidden="true">
          AI
        </span>
        <span className="ai-fab-dot" aria-hidden="true" />
      </button>

      <section
        className="ai-panel"
        style={panelStyle}
        data-open={open ? "true" : "false"}
        role="dialog"
        aria-label="AI 投研助手对话"
        aria-hidden={!open}
      >
        <header className="ai-panel-head">
          <div className="ai-head-avatar">AI</div>
          <div className="ai-head-copy">
            <div className="ai-head-title">
              AI 投研助手
              <span className="ai-model" title={modelLabel}>
                <ThunderboltOutlined />
                <span className="ai-model-text">{modelLabel}</span>
              </span>
            </div>
            <div className="ai-head-sub">
              <span className="ai-status-dot" />
              <span className="ai-head-sub-text">
                {activeFund
                  ? `已关联 ${activeFund.name || activeFund.code} · 可问净值走势`
                  : activeStock
                    ? `已关联 ${activeStock.name || activeStock.code} · 可问走势`
                    : watchPage
                      ? "已关联本地自选 · 可做组合分析"
                      : "在线 · 直接提问即可"}
              </span>
              <span className="ai-model ai-model-sm" title={modelLabel}>
                <ThunderboltOutlined />
                <span className="ai-model-text">{modelLabel}</span>
              </span>
            </div>
          </div>
          <div className="ai-head-actions">
            <Tooltip title="新对话">
              <Button
                type="text"
                size="small"
                icon={<PlusOutlined />}
                onClick={resetChat}
              />
            </Tooltip>
            <Tooltip title="收起">
              <Button
                type="text"
                size="small"
                icon={<CloseOutlined />}
                onClick={closePanel}
              />
            </Tooltip>
          </div>
        </header>

        <div className="ai-messages" ref={listRef}>
          {messages.map((item) => (
            <div className="ai-msg" data-role={item.role} data-error={item.error ? "true" : "false"} key={item.id}>
              <div className="ai-avatar" aria-hidden="true">
                {item.role === "assistant" ? "AI" : "我"}
              </div>
              <div className="ai-msg-main">
                <div className="ai-msg-meta">
                  {item.role === "assistant"
                    ? item.agentName || AGENT_LABELS.general
                    : "我"}
                  <span>{item.time}</span>
                  {item.market ? (
                    <span
                      className="ai-msg-context"
                      data-tone={
                        item.market.changePct > 0
                          ? "up"
                          : item.market.changePct < 0
                            ? "down"
                            : "flat"
                      }
                      title={`已附加 ${item.market.name}（${item.market.code}）${item.market.from} 至 ${item.market.to} 的日 K 数据，来源：${item.market.source}`}
                    >
                      <LineChartOutlined />
                      {item.market.kind === "fund" ? "基金 " : ""}
                      {item.market.code} · {item.market.days}
                      {item.market.sparse ? " 期" : " 日"}
                      {item.market.changePct == null
                        ? ""
                        : ` ${item.market.changePct > 0 ? "+" : ""}${Number(
                            item.market.changePct
                          ).toFixed(2)}%`}
                    </span>
                  ) : null}
                </div>
                <div className="ai-bubble">
                  {item.role === "assistant" ? (
                    item.streaming ? (
                      <>
                        {item.content}
                        <span className="ai-caret" aria-hidden="true" />
                      </>
                    ) : (
                      <TypewriterBubble
                        text={item.content}
                        animate={item.animate === true}
                        onGrow={scrollToBottom}
                      />
                    )
                  ) : (
                    item.content
                  )}
                </div>
                {item.role === "assistant" ? (
                  <Button
                    className="ai-copy"
                    type="text"
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => copyMessage(item.content)}
                  >
                    复制
                  </Button>
                ) : null}
              </div>
            </div>
          ))}

          {typing && !messages.some((item) => item.streaming) ? (
            <div className="ai-msg" data-role="assistant">
              <div className="ai-avatar" aria-hidden="true">
                AI
              </div>
              <div className="ai-msg-main">
                <div className="ai-msg-meta">
                  AI 助手
                  <span>
                    {phase === "collecting"
                      ? "正在读取本地自选"
                      : "正在思考"}
                  </span>
                </div>
                <div className="ai-bubble ai-bubble-typing" aria-label="正在生成回复">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div className="ai-compose">
          <div className="ai-input-box">
            <Input.TextArea
              ref={inputRef}
              value={input}
              variant="borderless"
              autoSize={{ minRows: 1, maxRows: 4 }}
              maxLength={500}
              placeholder="问我任何行情 / 基金 / 资产配置问题…"
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  sendText(input);
                }
              }}
            />
            <div className="ai-input-foot">
              <span className="ai-input-hint">Enter 发送 · Shift + Enter 换行</span>
              <span className="ai-input-count">{input.length}/500</span>
              <Tooltip title="发送">
                <Button
                  className="ai-send"
                  type="primary"
                  icon={<SendOutlined />}
                  disabled={!canSend}
                  onClick={() => sendText(input)}
                />
              </Tooltip>
            </div>
          </div>
        </div>

        <footer className="ai-panel-foot">
          <SafetyCertificateOutlined />
          内容由 AI 生成，仅供参考，不构成投资建议
        </footer>
      </section>
    </>
  );
}