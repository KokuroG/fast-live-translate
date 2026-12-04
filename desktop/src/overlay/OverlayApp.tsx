import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { createBackendApi, resolveBackendUrl } from "../api";
import type {
  AppConfig,
  LanguageCode,
  LanguageOption,
  LiveWsEvent,
  SourceLanguageCode,
  TranscriptEntry,
} from "../types";
import {
  computeDraggedBounds,
  computeResizedBounds,
  OVERLAY_MIN_HEIGHT,
  OVERLAY_MIN_WIDTH,
  type OverlayRect,
  type ResizeDirection,
} from "./overlayBounds";

const DEFAULT_LANGUAGES: LanguageOption[] = [
  { code: "zh-CN", name: "中文（普通话）" },
  { code: "en", name: "英语" },
  { code: "ja", name: "日语" },
  { code: "ko", name: "韩语" },
  { code: "fr", name: "法语" },
  { code: "ru", name: "俄语" },
  { code: "ar", name: "阿拉伯语" },
  { code: "es", name: "西班牙语" },
];

const RESIZE_HANDLES: Array<{ dir: ResizeDirection; label: string }> = [
  { dir: "n", label: "上边缘缩放" },
  { dir: "s", label: "下边缘缩放" },
  { dir: "e", label: "右边缘缩放" },
  { dir: "w", label: "左边缘缩放" },
  { dir: "ne", label: "右上角缩放" },
  { dir: "nw", label: "左上角缩放" },
  { dir: "sw", label: "左下角缩放" },
  { dir: "se", label: "右下角缩放" },
];

/**
 * 透明置顶实时字幕悬浮窗口组件，支持拖动定位、八向缩放、历史字幕滚动与顶部快捷控制。
 */
export function OverlayApp() {
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:18765");
  const api = useMemo(() => createBackendApi(backendUrl), [backendUrl]);

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [languages, setLanguages] = useState<LanguageOption[]>(DEFAULT_LANGUAGES);
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [draftTranslated, setDraftTranslated] = useState("");
  const [draftSource, setDraftSource] = useState("");
  const [clickThrough, setClickThrough] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isPinnedToBottom, setIsPinnedToBottom] = useState(true);

  // 浏览器预览环境下的本地位置与尺寸状态（Electron 环境直接调用原生窗口边界 IPC）
  const isElectron = typeof window !== "undefined" && Boolean(window.fltDesktop);
  const [browserRect, setBrowserRect] = useState<OverlayRect | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    document.body.className = "overlay-body";
    void resolveBackendUrl().then(setBackendUrl);
  }, []);

  useEffect(() => {
    const off = window.fltDesktop?.onClickThroughChanged((enabled) => {
      setClickThrough(enabled);
    });
    return () => off?.();
  }, []);

  // 初始化拉取配置与历史字幕，作为 WebSocket 建连前的补充兜底
  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      try {
        const [cfgRes, txRes] = await Promise.all([api.getConfig(), api.getTranscripts()]);
        if (!active) return;
        setConfig(cfgRes.config);
        setClickThrough(cfgRes.config.overlay.click_through);
        if (cfgRes.supported_languages.length > 0) {
          setLanguages(cfgRes.supported_languages);
        }
        if (txRes.entries.length > 0) {
          setEntries(txRes.entries.slice(-500));
        }
      } catch {
        // 忽略初始拉取失败，由 WebSocket 重连继续同步
      }
    };
    void bootstrap();
    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let timer: number | null = null;

    const connectWs = () => {
      if (!active) return;
      ws = new WebSocket(api.buildWsUrl());
      ws.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as LiveWsEvent;
          if (event.type === "init.snapshot") {
            setRunning(event.running);
            setConfig(event.config);
            setEntries(event.entries.slice(-500));
            setClickThrough(event.config.overlay.click_through);
            if (event.supported_languages.length > 0) {
              setLanguages(event.supported_languages);
            }
          } else if (event.type === "session.status") {
            setRunning(event.status === "running" || event.status === "connecting");
            if (event.status === "running") {
              setErrorMessage("");
            }
          } else if (event.type === "session.error") {
            setErrorMessage(event.message);
          } else if (event.type === "config.updated") {
            setConfig(event.config);
            setClickThrough(event.config.overlay.click_through);
          } else if (event.type === "subtitle.delta") {
            setDraftSource(event.source_text);
            setDraftTranslated(event.translated_text);
          } else if (event.type === "subtitle.final") {
            setDraftSource("");
            setDraftTranslated("");
            setEntries((prev) => [...prev.slice(-499), event.entry]);
          } else if (event.type === "subtitle.updated") {
            setDraftSource("");
            setDraftTranslated("");
            setEntries((prev) =>
              prev.some((item) => item.entry_id === event.entry.entry_id)
                ? prev.map((item) =>
                    item.entry_id === event.entry.entry_id ? event.entry : item,
                  )
                : [...prev.slice(-499), event.entry],
            );
          } else if (event.type === "subtitle.merged") {
            const removed = new Set(event.removed_ids);
            setEntries((prev) =>
              prev
                .filter((item) => !removed.has(item.entry_id))
                .map((item) =>
                  item.entry_id === event.kept_entry.entry_id ? event.kept_entry : item,
                ),
            );
          } else if (event.type === "subtitle.corrected") {
            setEntries((prev) =>
              prev.map((item) =>
                item.entry_id === event.entry_id
                  ? { ...item, corrected_text: event.corrected_text }
                  : item,
              ),
            );
          } else if (event.type === "subtitle.cleared") {
            setEntries([]);
            setDraftSource("");
            setDraftTranslated("");
          }
        } catch {
          // 忽略异常消息
        }
      };
      ws.onclose = () => {
        if (active) {
          timer = window.setTimeout(connectWs, 1200);
        }
      };
    };

    connectWs();
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
      ws?.close();
    };
  }, [api]);

  /**
   * 将字幕滚动容器定位至最底部以跟随最新译文。
   */
  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    setIsPinnedToBottom(true);
  }, []);

  // 处于贴底态时，新字幕或增量草稿到达自动滚到底部
  useEffect(() => {
    if (isPinnedToBottom) {
      scrollToBottom(false);
    }
  }, [entries, draftTranslated, isPinnedToBottom, scrollToBottom]);

  /**
   * 监听滚动位置变化，判断是否处于底部跟随状态。
   */
  const handleLinesScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsPinnedToBottom(distanceToBottom <= 24);
  };

  /**
   * 获取当前悬浮窗或预览容器的边界矩形。
   */
  const readCurrentBounds = async (): Promise<OverlayRect | null> => {
    if (isElectron && window.fltDesktop?.getOverlayBounds) {
      return await window.fltDesktop.getOverlayBounds();
    }
    if (browserRect) {
      return browserRect;
    }
    const el = surfaceRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  };

  /**
   * 将目标边界同步应用到 Electron 原生窗口或浏览器预览容器。
   */
  const applyLiveBounds = (rect: OverlayRect) => {
    if (isElectron && window.fltDesktop?.setOverlayBounds) {
      void window.fltDesktop.setOverlayBounds(rect);
    } else {
      setBrowserRect(rect);
    }
  };

  /**
   * 持久化最终窗口位置与尺寸至后端配置。
   */
  const persistBounds = (rect: OverlayRect) => {
    void api
      .patchConfig({
        overlay: {
          x: rect.x,
          y: rect.y,
          width: Math.max(OVERLAY_MIN_WIDTH, rect.width),
          height: Math.max(OVERLAY_MIN_HEIGHT, rect.height),
        },
      })
      .catch(() => {
        // 忽略后台持久化偶发错误
      });
  };

  /**
   * 开始拖动移动悬浮窗位置。
   */
  const handleDragPointerDown = async (evt: PointerEvent<HTMLDivElement>) => {
    if (clickThrough || evt.button !== 0) return;
    // 点击交互控件时不触发窗口拖动
    if ((evt.target as HTMLElement).closest("button, select, input")) {
      return;
    }
    evt.preventDefault();
    const startBounds = await readCurrentBounds();
    if (!startBounds) return;

    const startScreenX = evt.screenX;
    const startScreenY = evt.screenY;
    let latestBounds = startBounds;

    const handleMove = (moveEvt: globalThis.PointerEvent) => {
      const dx = moveEvt.screenX - startScreenX;
      const dy = moveEvt.screenY - startScreenY;
      latestBounds = computeDraggedBounds(
        startBounds,
        dx,
        dy,
        !isElectron,
        window.innerWidth,
        window.innerHeight,
      );
      applyLiveBounds(latestBounds);
    };

    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      persistBounds(latestBounds);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  /**
   * 开始沿指定方向拖拽缩放悬浮窗尺寸。
   */
  const handleResizePointerDown = async (
    direction: ResizeDirection,
    evt: PointerEvent<HTMLDivElement>,
  ) => {
    if (clickThrough || evt.button !== 0) return;
    evt.preventDefault();
    evt.stopPropagation();

    const startBounds = await readCurrentBounds();
    if (!startBounds) return;

    const startScreenX = evt.screenX;
    const startScreenY = evt.screenY;
    let latestBounds = startBounds;

    const handleMove = (moveEvt: globalThis.PointerEvent) => {
      const dx = moveEvt.screenX - startScreenX;
      const dy = moveEvt.screenY - startScreenY;
      latestBounds = computeResizedBounds(
        startBounds,
        direction,
        dx,
        dy,
        OVERLAY_MIN_WIDTH,
        OVERLAY_MIN_HEIGHT,
      );
      applyLiveBounds(latestBounds);
    };

    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      persistBounds(latestBounds);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  /**
   * 隐藏悬浮字幕窗口并同步更新后端配置中的可见状态。
   */
  const handleCloseOverlay = async () => {
    await window.fltDesktop?.setOverlayVisible(false);
    await api.patchConfig({ overlay: { visible: false } }).catch(() => {
      // 忽略网络异常，确保本地悬浮窗可即时隐藏
    });
  };

  /**
   * 在悬浮窗顶部控制栏中直接切换源语言。
   */
  const handleSourceLanguageChange = async (lang: SourceLanguageCode) => {
    setErrorMessage("");
    try {
      const res = await api.patchConfig({ source_language: lang });
      setConfig(res.config);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "源语言切换失败");
    }
  };

  /**
   * 在悬浮窗顶部控制栏中直接切换目标翻译语言。
   */
  const handleLanguageChange = async (lang: LanguageCode) => {
    setErrorMessage("");
    try {
      const res = await api.patchConfig({ target_language: lang });
      setConfig(res.config);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "目标语言切换失败");
    }
  };

  /**
   * 互换源语言与目标语言（若源语言为自动识别，则将原目标语言设为源语言并切换目标语言）。
   */
  const handleSwapLanguages = async () => {
    setErrorMessage("");
    const currentSource = config?.source_language ?? "auto";
    const currentTarget = config?.target_language ?? "zh-CN";
    const nextSource: SourceLanguageCode = currentTarget;
    const nextTarget: LanguageCode =
      currentSource !== "auto"
        ? currentSource
        : currentTarget === "zh-CN"
          ? "en"
          : "zh-CN";

    try {
      const res = await api.patchConfig({
        source_language: nextSource,
        target_language: nextTarget,
      });
      setConfig(res.config);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "语种互换失败");
    }
  };

  /**
   * 清空悬浮窗与主界面当前显示的实时译文记录（保留磁盘已保存文件）。
   */
  const handleClearSubtitles = async () => {
    setErrorMessage("");
    setEntries([]);
    setDraftSource("");
    setDraftTranslated("");
    try {
      await api.clearCurrentTranscripts();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "清空译文失败");
    }
  };

  /**
   * 在悬浮窗顶部控制栏中直接开始或停止实时听译。
   */
  const handleToggleSession = async () => {
    setErrorMessage("");
    try {
      if (running) {
        await api.stopSession();
        setRunning(false);
      } else {
        await api.startSession();
        setRunning(true);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "操作失败");
    }
  };

  const opacity = config?.overlay.opacity ?? 0.78;
  const fontSize = config?.overlay.font_size ?? 24;
  const showBilingual = config?.overlay.show_bilingual ?? true;

  const surfaceStyle = useMemo(() => {
    const base: Record<string, string | number> = {
      backgroundColor: `rgba(26, 34, 40, ${opacity})`,
    };
    if (!isElectron && browserRect) {
      base.position = "fixed";
      base.left = `${browserRect.x}px`;
      base.top = `${browserRect.y}px`;
      base.width = `${browserRect.width}px`;
      base.height = `${browserRect.height}px`;
    }
    return base;
  }, [opacity, isElectron, browserRect]);

  return (
    <div className="overlay-root">
      <div
        ref={surfaceRef}
        className={`overlay-surface${isElectron ? " overlay-surface-electron" : ""}`}
        style={surfaceStyle}
      >
        {!clickThrough && (
          <div className="overlay-dragbar" onPointerDown={(e) => void handleDragPointerDown(e)}>
            <div className="overlay-drag-zone" title="拖动调整悬浮窗位置">
              <svg
                className="overlay-grip-icon"
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="4" cy="3" r="1.2" />
                <circle cx="10" cy="3" r="1.2" />
                <circle cx="4" cy="7" r="1.2" />
                <circle cx="10" cy="7" r="1.2" />
                <circle cx="4" cy="11" r="1.2" />
                <circle cx="10" cy="11" r="1.2" />
              </svg>
              <span className="overlay-drag-title">Fast-live-Translate</span>
            </div>

            <div className="overlay-toolbar-actions">
              <select
                aria-label="源语言"
                className="overlay-select"
                value={config?.source_language ?? "auto"}
                onChange={(e) =>
                  void handleSourceLanguageChange(e.target.value as SourceLanguageCode)
                }
              >
                <option value="auto">自动识别</option>
                {languages.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="overlay-swap-btn"
                aria-label="互换源语言和目标语言"
                title="互换源语言与目标语言"
                onClick={() => void handleSwapLanguages()}
              >
                ⇄
              </button>

              <select
                aria-label="目标语言"
                className="overlay-select"
                value={config?.target_language ?? "zh-CN"}
                onChange={(e) => void handleLanguageChange(e.target.value as LanguageCode)}
              >
                {languages.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className={`overlay-action-btn ${running ? "overlay-action-stop" : "overlay-action-start"}`}
                onClick={() => void handleToggleSession()}
              >
                {running ? "停止听译" : "开始听译"}
              </button>

              <button
                type="button"
                className="overlay-clear-btn"
                onClick={() => void handleClearSubtitles()}
              >
                清空
              </button>

              <button
                type="button"
                className="overlay-close-btn"
                aria-label="关闭悬浮窗"
                onClick={() => void handleCloseOverlay()}
              >
                ×
              </button>
            </div>
          </div>
        )}

        {errorMessage && !clickThrough && (
          <div className="overlay-error-strip" role="alert">
            {errorMessage}
          </div>
        )}

        <div
          ref={scrollRef}
          className="overlay-lines"
          tabIndex={0}
          aria-label="历史与实时翻译字幕"
          onScroll={handleLinesScroll}
        >
          {entries.map((item) => (
            <div key={item.entry_id} className="overlay-entry-item">
              <p className="overlay-line" style={{ fontSize: `${fontSize}px` }}>
                {item.corrected_text || item.translated_text}
              </p>
              {showBilingual && item.source_text && (
                <p className="overlay-line-sub">{item.source_text}</p>
              )}
            </div>
          ))}

          {draftTranslated && (
            <div className="overlay-entry-item">
              <p className="overlay-line" style={{ fontSize: `${fontSize}px` }}>
                {draftTranslated}
              </p>
              {showBilingual && draftSource && (
                <p className="overlay-line-sub">{draftSource}</p>
              )}
            </div>
          )}
        </div>

        {!isPinnedToBottom && !clickThrough && (
          <button
            type="button"
            className="overlay-jump-btn"
            onClick={() => scrollToBottom(true)}
          >
            回到底部
          </button>
        )}

        {!clickThrough &&
          RESIZE_HANDLES.map((handle) => (
            <div
              key={handle.dir}
              role="separator"
              aria-label={handle.label}
              data-resize-dir={handle.dir}
              className={`overlay-resize-handle overlay-resize-${handle.dir}`}
              onPointerDown={(e) => void handleResizePointerDown(handle.dir, e)}
            >
              {handle.dir === "se" && (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d="M10.5 3.5L3.5 10.5M10.5 7.5L7.5 10.5" strokeLinecap="round" />
                </svg>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
