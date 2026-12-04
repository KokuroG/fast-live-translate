import { useEffect, useMemo, useState } from "react";
import { createBackendApi, resolveBackendUrl } from "../api";
import type { AppConfig, LiveWsEvent, TranscriptEntry } from "../types";

/**
 * 透明置顶实时字幕悬浮窗口组件。
 */
export function OverlayApp() {
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:18765");
  const api = useMemo(() => createBackendApi(backendUrl), [backendUrl]);

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [draftTranslated, setDraftTranslated] = useState("");
  const [draftSource, setDraftSource] = useState("");
  const [clickThrough, setClickThrough] = useState(false);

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
            setConfig(event.config);
            setEntries(event.entries);
            setClickThrough(event.config.overlay.click_through);
          } else if (event.type === "config.updated") {
            setConfig(event.config);
            setClickThrough(event.config.overlay.click_through);
          } else if (event.type === "subtitle.delta") {
            setDraftSource(event.source_text);
            setDraftTranslated(event.translated_text);
          } else if (event.type === "subtitle.final") {
            setDraftSource("");
            setDraftTranslated("");
            setEntries((prev) => [...prev.slice(-30), event.entry]);
          } else if (event.type === "subtitle.corrected") {
            setEntries((prev) =>
              prev.map((item) =>
                item.entry_id === event.entry_id
                  ? { ...item, corrected_text: event.corrected_text }
                  : item,
              ),
            );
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

  const maxLines = config?.overlay.max_lines ?? 3;
  const opacity = config?.overlay.opacity ?? 0.78;
  const fontSize = config?.overlay.font_size ?? 24;
  const showBilingual = config?.overlay.show_bilingual ?? true;
  const visibleEntries = entries.slice(-Math.max(1, draftTranslated ? maxLines - 1 : maxLines));

  const toggleClickThrough = async () => {
    const next = !clickThrough;
    setClickThrough(next);
    await window.fltDesktop?.setOverlayClickThrough(next);
    await api.patchConfig({ overlay: { click_through: next } });
  };

  return (
    <div className="overlay-root">
      <div
        className="overlay-surface"
        style={{ backgroundColor: `rgba(26, 34, 40, ${opacity})` }}
      >
        {!clickThrough && (
          <div className="overlay-dragbar">
            <span className="overlay-drag-title">Fast-live-Translate</span>
            <button
              type="button"
              className="overlay-pin-btn"
              onClick={() => void toggleClickThrough()}
            >
              锁定穿透
            </button>
          </div>
        )}

        <div className="overlay-lines">
          {visibleEntries.map((item) => (
            <div key={item.entry_id}>
              <p className="overlay-line" style={{ fontSize: `${fontSize}px` }}>
                {item.corrected_text || item.translated_text}
              </p>
              {showBilingual && item.source_text && (
                <p className="overlay-line-sub">{item.source_text}</p>
              )}
            </div>
          ))}

          {draftTranslated && (
            <div>
              <p className="overlay-line" style={{ fontSize: `${fontSize}px` }}>
                {draftTranslated}
              </p>
              {showBilingual && draftSource && (
                <p className="overlay-line-sub">{draftSource}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
