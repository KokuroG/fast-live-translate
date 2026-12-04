import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { createBackendApi, resolveBackendUrl } from "../api";
import { OnboardingFlow } from "../components/OnboardingFlow";
import { TopLayerDialog } from "../components/TopLayerDialog";
import type {
  AppConfig,
  GlossaryDocument,
  LanguageCode,
  LanguageOption,
  LiveWsEvent,
  SourceLanguageCode,
  TranscriptEntry,
  TranscriptHistoryItem,
  WindowTarget,
} from "../types";

type ActivePanel = "overlay" | "glossary" | "history" | "engine" | null;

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

/**
 * 主控制工作区应用组件，提供窗口选择、语种切换、实时开关、弹出式配置及字幕记录视图。
 */
export function ControlApp() {
  const [backendUrl, setBackendUrl] = useState<string>("http://127.0.0.1:18765");
  const api = useMemo(() => createBackendApi(backendUrl), [backendUrl]);

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [languages, setLanguages] = useState<LanguageOption[]>(DEFAULT_LANGUAGES);
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const [apiKeyMasked, setApiKeyMasked] = useState("");
  const [running, setRunning] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [windows, setWindows] = useState<WindowTarget[]>([]);
  const [glossaries, setGlossaries] = useState<GlossaryDocument[]>([]);
  const [historyList, setHistoryList] = useState<TranscriptHistoryItem[]>([]);
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [draftTranslated, setDraftTranslated] = useState("");
  const [draftSource, setDraftSource] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);

  const [newTermSource, setNewTermSource] = useState("");
  const [newTermTarget, setNewTermTarget] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [liveModelInput, setLiveModelInput] = useState("gemini-4-live-translate");
  const [researchModelInput, setResearchModelInput] = useState("gemini-4-hydrogen");

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.body.className = "workspace-body";
    void resolveBackendUrl().then(setBackendUrl);
  }, []);

  const refreshWindows = useCallback(async () => {
    try {
      const res = await api.getWindows();
      setWindows(res.windows);
    } catch {
      // 忽略启动初期瞬时连接失败
    }
  }, [api]);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const loadInitial = async () => {
      try {
        const [cfgRes, winRes, glRes, trRes, healthRes] = await Promise.all([
          api.getConfig(),
          api.getWindows(),
          api.getGlossaries(),
          api.getTranscripts(),
          api.getHealth(),
        ]);
        if (!active) return;
        setConfig(cfgRes.config);
        setNeedsOnboarding(cfgRes.needs_onboarding);
        setConfigLoaded(true);
        setLanguages(cfgRes.supported_languages);
        setApiKeyConfigured(cfgRes.api_key_configured);
        setApiKeyMasked(cfgRes.api_key_masked);
        setLiveModelInput(cfgRes.config.live_model);
        setResearchModelInput(cfgRes.config.research_model);
        setWindows(winRes.windows);
        setGlossaries(glRes.glossaries);
        setEntries(trRes.entries);
        setRunning(healthRes.running);
      } catch {
        // 等待 WebSocket 重连自动同步
      }
    };

    const connectWs = () => {
      if (!active) return;
      ws = new WebSocket(api.buildWsUrl());
      ws.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as LiveWsEvent;
          if (event.type === "init.snapshot") {
            setRunning(event.running);
            setConfig(event.config);
            setNeedsOnboarding(event.needs_onboarding);
            setConfigLoaded(true);
            setLanguages(event.supported_languages);
            setApiKeyConfigured(event.api_key_configured);
            setApiKeyMasked(event.api_key_masked);
            setLiveModelInput(event.config.live_model);
            setResearchModelInput(event.config.research_model);
            setGlossaries(event.glossaries);
            setEntries(event.entries);
          } else if (event.type === "session.status") {
            setRunning(event.status === "running" || event.status === "connecting");
            if (event.status === "running") {
              setErrorMessage("");
            }
          } else if (event.type === "session.error") {
            setErrorMessage(event.message);
          } else if (event.type === "audio.level") {
            setAudioLevel(event.level);
          } else if (event.type === "subtitle.delta") {
            setDraftSource(event.source_text);
            setDraftTranslated(event.translated_text);
          } else if (event.type === "subtitle.final") {
            setDraftSource("");
            setDraftTranslated("");
            setEntries((prev) => [...prev.slice(-149), event.entry]);
          } else if (event.type === "subtitle.updated") {
            setDraftSource("");
            setDraftTranslated("");
            setEntries((prev) =>
              prev.some((item) => item.entry_id === event.entry.entry_id)
                ? prev.map((item) =>
                    item.entry_id === event.entry.entry_id ? event.entry : item,
                  )
                : [...prev.slice(-149), event.entry],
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
          } else if (event.type === "topic.updated") {
            setConfig((prev) => (prev ? { ...prev, detected_topic: event.topic } : prev));
          } else if (event.type === "glossary.updated") {
            setGlossaries(event.glossaries);
          } else if (event.type === "config.updated") {
            setConfig(event.config);
            setNeedsOnboarding(event.needs_onboarding);
            setConfigLoaded(true);
            setApiKeyConfigured(event.api_key_configured);
            setApiKeyMasked(event.api_key_masked);
          }
        } catch {
          // 忽略异常消息帧
        }
      };
      ws.onclose = () => {
        if (active) {
          reconnectTimer = window.setTimeout(connectWs, 1200);
        }
      };
    };

    void loadInitial();
    connectWs();

    return () => {
      active = false;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      ws?.close();
    };
  }, [api]);

  useEffect(() => {
    void window.fltDesktop?.syncRunningState(running);
  }, [running]);

  /**
   * 清空当前实时译文与草稿（保留已落盘历史文件）。
   */
  const handleClearCurrentTranscripts = async () => {
    setErrorMessage("");
    setEntries([]);
    setDraftSource("");
    setDraftTranslated("");
    try {
      await api.clearCurrentTranscripts();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "清空实时译文失败");
    }
  };

  /**
   * 刷新翻译历史文件列表。
   */
  const loadHistory = useCallback(async () => {
    try {
      const res = await api.getTranscriptHistory();
      setHistoryList(res.sessions);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "加载翻译历史失败");
    }
  }, [api]);

  /**
   * 打开翻译历史管理弹窗并刷新文件列表。
   */
  const handleOpenHistoryPanel = () => {
    setActivePanel("history");
    void loadHistory();
  };

  /**
   * 在系统文件管理器中定位并选中指定历史字幕文件。
   */
  const handleLocateHistory = async (stem: string) => {
    try {
      await api.locateTranscriptHistory(stem);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "定位历史文件失败");
    }
  };

  /**
   * 使用系统默认应用打开指定历史字幕文件。
   */
  const handleOpenHistoryFile = async (stem: string) => {
    try {
      await api.openTranscriptHistory(stem);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "打开历史文件失败");
    }
  };

  /**
   * 删除指定历史字幕文件集合并刷新列表。
   */
  const handleDeleteHistory = async (stem: string) => {
    try {
      const res = await api.deleteTranscriptHistory(stem);
      setHistoryList(res.sessions);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "删除历史文件失败");
    }
  };

  const updateConfigPatch = async (
    patch: Partial<Omit<AppConfig, "overlay">> & {
      api_key?: string;
      overlay?: Partial<AppConfig["overlay"]>;
    },
  ) => {
    try {
      const res = await api.patchConfig(patch);
      setConfig(res.config);
      setNeedsOnboarding(res.needs_onboarding);
      setApiKeyConfigured(res.api_key_configured);
      setApiKeyMasked(res.api_key_masked);
      if (patch.overlay && typeof patch.overlay.visible === "boolean") {
        await window.fltDesktop?.setOverlayVisible(patch.overlay.visible);
      }
      if (patch.overlay && typeof patch.overlay.click_through === "boolean") {
        await window.fltDesktop?.setOverlayClickThrough(patch.overlay.click_through);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "配置更新失败");
    }
  };

  const handleToggleSession = async () => {
    setErrorMessage("");
    try {
      if (running) {
        await api.stopSession();
        setRunning(false);
        setAudioLevel(0);
      } else {
        await api.startSession();
        setRunning(true);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "操作失败");
    }
  };

  const handleWindowChange = async (value: string) => {
    const hwnd = Number(value);
    const chosen = windows.find((item) => item.hwnd === hwnd);
    if (!chosen) return;
    await updateConfigPatch({
      target_hwnd: chosen.hwnd,
      target_pid: chosen.pid,
      target_window_title: chosen.title,
      audio_mode: chosen.is_system_default ? "system_loopback" : "process_loopback",
    });
  };

  const handleImportGlossary = async () => {
    if (window.fltDesktop?.openGlossaryFileDialog) {
      const file = await window.fltDesktop.openGlossaryFileDialog();
      if (!file) return;
      const res = await api.importGlossary(file.filename, file.content, config?.target_language);
      setGlossaries(res.glossaries);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleWebFileSelected = async (evt: ChangeEvent<HTMLInputElement>) => {
    const file = evt.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = await api.importGlossary(file.name, text, config?.target_language);
    setGlossaries(res.glossaries);
    evt.target.value = "";
  };

  const handleAddTerm = async () => {
    if (!newTermSource.trim() || !newTermTarget.trim()) return;
    const res = await api.addTerm(newTermSource.trim(), newTermTarget.trim(), config?.target_language);
    setGlossaries(res.glossaries);
    setNewTermSource("");
    setNewTermTarget("");
  };

  const handleSaveEngineConfig = async () => {
    await updateConfigPatch({
      live_model: liveModelInput.trim() || "gemini-3.5-live-translate-preview",
      research_model: researchModelInput.trim() || "gemini-4-hydrogen",
      ...(apiKeyInput.trim() ? { api_key: apiKeyInput.trim() } : {}),
    });
    setApiKeyInput("");
    setActivePanel(null);
  };

  if (configLoaded && needsOnboarding) {
    return (
      <OnboardingFlow
        apiKeyConfigured={apiKeyConfigured}
        apiKeyMasked={apiKeyMasked}
        initialLiveModel={config?.live_model ?? "gemini-4-live-translate"}
        initialResearchModel={config?.research_model ?? "gemini-4-hydrogen"}
        onPatchConfig={(patch) => api.patchConfig(patch)}
        onFinished={(res) => {
          setConfig(res.config);
          setApiKeyConfigured(res.api_key_configured);
          setApiKeyMasked(res.api_key_masked);
          setLiveModelInput(res.config.live_model);
          setResearchModelInput(res.config.research_model);
          setNeedsOnboarding(false);
        }}
      />
    );
  }

  return (
    <main className="workspace-shell">
      <header className="top-bar">
        <div className="brand-cluster">
          <h1 className="brand-title">Fast-live-Translate</h1>
          <div className="audio-meter" aria-label="音频输入电平">
            <div
              className="audio-meter-fill"
              style={{ transform: `scaleX(${Math.max(0.05, audioLevel)})` }}
            />
          </div>
        </div>

        <div className="top-actions">
          <button
            type="button"
            className={`btn ${running ? "btn-recording" : "btn-primary"}`}
            onClick={() => void handleToggleSession()}
          >
            {running ? "停止听译" : "开始听译"}
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setActivePanel("overlay")}
          >
            悬浮窗样式
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setActivePanel("glossary")}
          >
            术语库
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={handleOpenHistoryPanel}
          >
            翻译历史
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setActivePanel("engine")}
          >
            引擎配置
          </button>
        </div>
      </header>

      <section className="control-surface" aria-label="听译控制">
        <div className="selector-row">
          <div className="field-group">
            <label className="field-label" htmlFor="window-select">
              目标窗口
            </label>
            <div className="window-select-wrap">
              <select
                id="window-select"
                className="select-input"
                value={config?.target_hwnd ?? 0}
                onChange={(e) => void handleWindowChange(e.target.value)}
              >
                {windows.length === 0 ? (
                  <option value={0}>系统默认音频输出（全局环回）</option>
                ) : (
                  windows.map((win) => (
                    <option key={`${win.hwnd}-${win.pid}`} value={win.hwnd}>
                      {win.title}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => void refreshWindows()}
              >
                刷新
              </button>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="source-lang-select">
              源语言
            </label>
            <select
              id="source-lang-select"
              className="select-input"
              value={config?.source_language ?? "auto"}
              onChange={(e) =>
                void updateConfigPatch({ source_language: e.target.value as SourceLanguageCode })
              }
            >
              <option value="auto">自动识别</option>
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="target-lang-select">
              目标语言
            </label>
            <select
              id="target-lang-select"
              className="select-input"
              value={config?.target_language ?? "zh-CN"}
              onChange={(e) =>
                void updateConfigPatch({ target_language: e.target.value as LanguageCode })
              }
            >
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="switch-grid">
          <label className="switch-item">
            <span>悬浮字幕</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.overlay.visible ?? true}
              onChange={(e) =>
                void updateConfigPatch({ overlay: { visible: e.target.checked } })
              }
            />
          </label>

          <label className="switch-item">
            <span>双语对照</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.overlay.show_bilingual ?? true}
              onChange={(e) =>
                void updateConfigPatch({ overlay: { show_bilingual: e.target.checked } })
              }
            />
          </label>

          <label className="switch-item">
            <span>自动主题识别</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.topic_detection_enabled ?? true}
              onChange={(e) =>
                void updateConfigPatch({ topic_detection_enabled: e.target.checked })
              }
            />
          </label>

          <label className="switch-item">
            <span>后台联网修正</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.web_research_enabled ?? true}
              onChange={(e) =>
                void updateConfigPatch({ web_research_enabled: e.target.checked })
              }
            />
          </label>

          <label className="switch-item">
            <span>自动同步术语</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.auto_sync_glossary ?? true}
              onChange={(e) =>
                void updateConfigPatch({ auto_sync_glossary: e.target.checked })
              }
            />
          </label>

          <label className="switch-item">
            <span>译文播报</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.audio_playback_enabled ?? false}
              onChange={(e) =>
                void updateConfigPatch({ audio_playback_enabled: e.target.checked })
              }
            />
          </label>
        </div>

        {errorMessage && (
          <div className="error-banner" role="alert">
            {errorMessage}
          </div>
        )}
      </section>

      <section className="transcript-stage" aria-label="实时翻译记录">
        <div className="transcript-header">
          <h2 className="transcript-heading">实时译文</h2>
          {config?.detected_topic && (
            <span className="topic-value">{config.detected_topic}</span>
          )}
          <div className="transcript-header-actions">
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => void handleClearCurrentTranscripts()}
            >
              清空译文
            </button>
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => void api.openTranscriptsDir()}
            >
              打开记录目录
            </button>
          </div>
        </div>

        <div className="transcript-list">
          {entries.map((item) => (
            <article key={item.entry_id} className="transcript-row">
              <div className="transcript-meta tabular-nums">
                <span>#{item.index}</span>
                <span>{item.elapsed_end_sec.toFixed(1)}s</span>
              </div>
              <p className="transcript-translated">
                {item.corrected_text || item.translated_text}
              </p>
              {(config?.overlay.show_bilingual ?? true) && item.source_text && (
                <p className="transcript-source">{item.source_text}</p>
              )}
            </article>
          ))}

          {draftTranslated && (
            <div className="transcript-draft">
              <p className="transcript-translated">{draftTranslated}</p>
              {(config?.overlay.show_bilingual ?? true) && draftSource && (
                <p className="transcript-source">{draftSource}</p>
              )}
            </div>
          )}
        </div>
      </section>

      <TopLayerDialog
        open={activePanel === "overlay"}
        title="悬浮窗样式"
        onClose={() => setActivePanel(null)}
      >
        <div className="form-grid">
          <div className="field-group">
            <label className="field-label" htmlFor="overlay-opacity">
              背景透明度 ({Math.round((config?.overlay.opacity ?? 0.78) * 100)}%)
            </label>
            <div className="range-row">
              <input
                id="overlay-opacity"
                type="range"
                min={0.2}
                max={0.98}
                step={0.02}
                value={config?.overlay.opacity ?? 0.78}
                onChange={(e) =>
                  void updateConfigPatch({ overlay: { opacity: Number(e.target.value) } })
                }
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="overlay-font-size">
              字幕字号 ({config?.overlay.font_size ?? 24}px)
            </label>
            <div className="range-row">
              <input
                id="overlay-font-size"
                type="range"
                min={14}
                max={48}
                step={1}
                value={config?.overlay.font_size ?? 24}
                onChange={(e) =>
                  void updateConfigPatch({ overlay: { font_size: Number(e.target.value) } })
                }
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="overlay-max-lines">
              显示行数 ({config?.overlay.max_lines ?? 3})
            </label>
            <div className="range-row">
              <input
                id="overlay-max-lines"
                type="range"
                min={1}
                max={8}
                step={1}
                value={config?.overlay.max_lines ?? 3}
                onChange={(e) =>
                  void updateConfigPatch({ overlay: { max_lines: Number(e.target.value) } })
                }
              />
            </div>
          </div>

          <label className="switch-item">
            <span>鼠标点击穿透</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.overlay.click_through ?? false}
              onChange={(e) =>
                void updateConfigPatch({ overlay: { click_through: e.target.checked } })
              }
            />
          </label>
        </div>
      </TopLayerDialog>

      <TopLayerDialog
        open={activePanel === "glossary"}
        title="术语库"
        onClose={() => setActivePanel(null)}
      >
        <div className="glossary-toolbar">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleImportGlossary()}
          >
            导入术语文件
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => void api.openSystemDir("glossaries")}
          >
            打开术语库目录
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.csv,.tsv,.txt"
            hidden
            onChange={(e) => void handleWebFileSelected(e)}
          />
        </div>

        <div className="glossary-form-row">
          <input
            type="text"
            className="text-input"
            aria-label="源词"
            placeholder="源词"
            value={newTermSource}
            onChange={(e) => setNewTermSource(e.target.value)}
          />
          <input
            type="text"
            className="text-input"
            aria-label="目标译名"
            placeholder="目标译名"
            value={newTermTarget}
            onChange={(e) => setNewTermTarget(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleAddTerm()}
          >
            添加
          </button>
        </div>

        <div className="glossary-list">
          {glossaries.map((group) => (
            <div key={group.filename} className="glossary-group">
              <div className="glossary-group-head">
                <strong>{group.label}</strong>
                <label className="switch-item">
                  <span>启用</span>
                  <input
                    type="checkbox"
                    {...({ switch: "" } as Record<string, string>)}
                    checked={group.enabled}
                    onChange={(e) =>
                      void api
                        .toggleGlossary(group.filename, e.target.checked)
                        .then((r) => setGlossaries(r.glossaries))
                    }
                  />
                </label>
              </div>
              {group.terms.map((term) => (
                <div key={`${group.filename}-${term.source_term}`} className="term-row">
                  <span>
                    {term.source_term} → {term.target_term}
                  </span>
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() =>
                      void api
                        .deleteTerm(group.filename, term.source_term)
                        .then((r) => setGlossaries(r.glossaries))
                    }
                  >
                    删除
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </TopLayerDialog>

      <TopLayerDialog
        open={activePanel === "engine"}
        title="引擎配置"
        onClose={() => setActivePanel(null)}
      >
        <div className="form-grid">
          <div className="field-group">
            <label className="field-label" htmlFor="api-key-input">
              Gemini API 密钥 {apiKeyConfigured ? `(${apiKeyMasked})` : ""}
            </label>
            <input
              id="api-key-input"
              type="password"
              className="text-input"
              placeholder={apiKeyConfigured ? apiKeyMasked : "GEMINI_API_KEY"}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="live-model-input">
              实时听译模型
            </label>
            <input
              id="live-model-input"
              type="text"
              className="text-input"
              value={liveModelInput}
              onChange={(e) => setLiveModelInput(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="research-model-input">
              联网术语研究模型
            </label>
            <input
              id="research-model-input"
              type="text"
              className="text-input"
              value={researchModelInput}
              onChange={(e) => setResearchModelInput(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="audio-mode-select">
              音频采集模式
            </label>
            <select
              id="audio-mode-select"
              className="select-input"
              value={config?.audio_mode ?? "process_loopback"}
              onChange={(e) =>
                void updateConfigPatch({
                  audio_mode: e.target.value as AppConfig["audio_mode"],
                })
              }
            >
              <option value="process_loopback">窗口进程环回</option>
              <option value="system_loopback">系统全局环回</option>
            </select>
          </div>

          <label className="switch-item">
            <span>目标语直出</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.echo_target_language ?? true}
              onChange={(e) =>
                void updateConfigPatch({ echo_target_language: e.target.checked })
              }
            />
          </label>

          <label className="switch-item">
            <span>单句自动合并</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.sentence_merge_enabled ?? true}
              onChange={(e) =>
                void updateConfigPatch({ sentence_merge_enabled: e.target.checked })
              }
            />
          </label>

          <label className="switch-item">
            <span>译文实时优化</span>
            <input
              type="checkbox"
              {...({ switch: "" } as Record<string, string>)}
              checked={config?.sentence_optimize_enabled ?? true}
              onChange={(e) =>
                void updateConfigPatch({ sentence_optimize_enabled: e.target.checked })
              }
            />
          </label>

          <div className="glossary-toolbar">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleSaveEngineConfig()}
            >
              保存配置
            </button>
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => void api.openSystemDir("root")}
            >
              打开配置目录
            </button>
          </div>
        </div>
      </TopLayerDialog>

      <TopLayerDialog
        open={activePanel === "history"}
        title="翻译历史"
        onClose={() => setActivePanel(null)}
      >
        <div className="glossary-toolbar">
          <button type="button" className="btn btn-compact" onClick={() => void loadHistory()}>
            刷新
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => void api.openSystemDir("transcripts")}
          >
            打开历史目录
          </button>
        </div>

        <div className="history-list">
          {historyList.length === 0 ? (
            <div className="history-empty">暂无已保存的翻译历史文件</div>
          ) : (
            historyList.map((item) => (
              <div key={item.stem} className="history-row">
                <div className="history-meta">
                  <strong className="history-name">{item.name}</strong>
                  <span className="history-info tabular-nums">
                    {item.formats.join(" / ").toUpperCase()} ·{" "}
                    {Math.max(1, Math.round(item.size_bytes / 1024))} KB ·{" "}
                    {item.modified_at.replace("T", " ").slice(0, 19)}
                  </span>
                </div>
                <div className="history-actions">
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() => void handleLocateHistory(item.stem)}
                  >
                    定位
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={() => void handleOpenHistoryFile(item.stem)}
                  >
                    打开
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact btn-danger-outline"
                    onClick={() => void handleDeleteHistory(item.stem)}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </TopLayerDialog>
    </main>
  );
}
