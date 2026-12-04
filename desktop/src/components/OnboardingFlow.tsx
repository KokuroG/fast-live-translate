import { useState } from "react";
import type { PublicConfigResponse } from "../types";

const AI_STUDIO_KEY_URL = "https://aistudio.google.com/api-keys";

const LIVE_MODEL_PRESETS = [
  { value: "gemini-4-live-translate", label: "gemini-4-live-translate" },
  { value: "gemini-3.5-live-translate-preview", label: "gemini-3.5-live-translate-preview" },
  { value: "gemini-3.8-live", label: "gemini-3.8-live" },
];

const RESEARCH_MODEL_PRESETS = [
  { value: "gemini-4-hydrogen", label: "gemini-4-hydrogen" },
  { value: "gemini-4-argon", label: "gemini-4-argon" },
  { value: "gemini-4-neon", label: "gemini-4-neon" },
];

interface OnboardingFlowProps {
  apiKeyConfigured: boolean;
  apiKeyMasked: string;
  initialLiveModel: string;
  initialResearchModel: string;
  onPatchConfig: (patch: {
    api_key?: string;
    live_model?: string;
    research_model?: string;
    onboarding_completed?: boolean;
  }) => Promise<PublicConfigResponse>;
  onFinished: (res: PublicConfigResponse) => void;
}

/**
 * 初次启动或缺少 .env 时展示的两步式配置引导界面。
 */
export function OnboardingFlow({
  apiKeyConfigured,
  apiKeyMasked,
  initialLiveModel,
  initialResearchModel,
  onPatchConfig,
  onFinished,
}: OnboardingFlowProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);

  const defaultLive = initialLiveModel || "gemini-4-live-translate";
  const defaultResearch = initialResearchModel || "gemini-4-hydrogen";
  const isLivePreset = LIVE_MODEL_PRESETS.some((item) => item.value === defaultLive);
  const isResearchPreset = RESEARCH_MODEL_PRESETS.some((item) => item.value === defaultResearch);

  const [livePreset, setLivePreset] = useState(isLivePreset ? defaultLive : "__custom__");
  const [liveCustom, setLiveCustom] = useState(defaultLive);
  const [researchPreset, setResearchPreset] = useState(
    isResearchPreset ? defaultResearch : "__custom__",
  );
  const [researchCustom, setResearchCustom] = useState(defaultResearch);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  /**
   * 在系统默认浏览器中打开 Google AI Studio API 密钥页面。
   */
  const handleOpenAiStudio = () => {
    if (window.fltDesktop?.openExternalUrl) {
      void window.fltDesktop.openExternalUrl(AI_STUDIO_KEY_URL);
      return;
    }
    window.open(AI_STUDIO_KEY_URL, "_blank", "noopener,noreferrer");
  };

  /**
   * 校验并保存第一步输入的 API 密钥至本地 .env 后进入第二步模型配置。
   */
  const handleNextStep = async () => {
    setErrorMessage("");
    const cleanedKey = apiKeyInput.trim();
    if (!cleanedKey && !apiKeyConfigured) {
      setErrorMessage("请填写有效的 Gemini API 密钥后再进入下一步。");
      return;
    }

    setSubmitting(true);
    try {
      if (cleanedKey) {
        await onPatchConfig({ api_key: cleanedKey });
      }
      setStep(2);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "保存 API 密钥失败");
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * 保存第二步所选模型配置并标记完成引导，随后切换至 GUI 主界面。
   */
  const handleFinish = async () => {
    setErrorMessage("");
    const liveModel = (livePreset === "__custom__" ? liveCustom : livePreset).trim();
    const researchModel = (researchPreset === "__custom__" ? researchCustom : researchPreset).trim();
    if (!liveModel || !researchModel) {
      setErrorMessage("请填写完整的实时听译模型与联网研究模型名称。");
      return;
    }

    setSubmitting(true);
    try {
      const res = await onPatchConfig({
        live_model: liveModel,
        research_model: researchModel,
        onboarding_completed: true,
      });
      onFinished(res);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "保存模型配置失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="onboarding-shell">
      <section className="onboarding-panel" aria-label="初始化引导">
        <header className="onboarding-head">
          <h1 className="brand-title">Fast-live-Translate</h1>
          <span className="onboarding-step-indicator tabular-nums">
            {step === 1 ? "步骤 1 / 2 · 配置 API 密钥" : "步骤 2 / 2 · 选择模型配置"}
          </span>
        </header>

        {errorMessage && (
          <div className="error-banner" role="alert">
            {errorMessage}
          </div>
        )}

        {step === 1 ? (
          <div className="onboarding-body">
            <h2 className="onboarding-title">获取并填写 Gemini API 密钥</h2>
            <ol className="onboarding-guide-list">
              <li>点击下方按钮前往 Google AI Studio API 密钥页面并登录 Google 账号。</li>
              <li>在页面中点击 Create API key 创建新密钥（或复制已有可用密钥）。</li>
              <li>将密钥粘贴至下方输入框后点击下一步，系统将自动生成本地 .env 配置。</li>
            </ol>

            <div className="onboarding-link-row">
              <button
                type="button"
                className="btn btn-compact"
                onClick={handleOpenAiStudio}
              >
                前往 Google AI Studio 获取密钥
              </button>
              <a
                className="onboarding-url-link"
                href={AI_STUDIO_KEY_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                {AI_STUDIO_KEY_URL}
              </a>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="onboarding-api-key">
                Gemini API 密钥 {apiKeyConfigured ? `(${apiKeyMasked})` : ""}
              </label>
              <div className="onboarding-key-row">
                <input
                  id="onboarding-api-key"
                  type={showKey ? "text" : "password"}
                  className="text-input"
                  placeholder={apiKeyConfigured ? apiKeyMasked : "AIza..."}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? "隐藏" : "显示"}
                </button>
              </div>
            </div>

            <div className="onboarding-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting}
                onClick={() => void handleNextStep()}
              >
                {submitting ? "正在保存..." : "下一步"}
              </button>
            </div>
          </div>
        ) : (
          <div className="onboarding-body">
            <h2 className="onboarding-title">选择听译与术语研究模型</h2>

            <div className="form-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="onboarding-live-select">
                  实时听译模型
                </label>
                <select
                  id="onboarding-live-select"
                  className="select-input"
                  value={livePreset}
                  onChange={(e) => {
                    const val = e.target.value;
                    setLivePreset(val);
                    if (val !== "__custom__") {
                      setLiveCustom(val);
                    }
                  }}
                >
                  {LIVE_MODEL_PRESETS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                  <option value="__custom__">自定义模型名称</option>
                </select>
                {livePreset === "__custom__" && (
                  <input
                    aria-label="自定义实时听译模型"
                    type="text"
                    className="text-input"
                    value={liveCustom}
                    onChange={(e) => setLiveCustom(e.target.value)}
                  />
                )}
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="onboarding-research-select">
                  联网术语研究模型
                </label>
                <select
                  id="onboarding-research-select"
                  className="select-input"
                  value={researchPreset}
                  onChange={(e) => {
                    const val = e.target.value;
                    setResearchPreset(val);
                    if (val !== "__custom__") {
                      setResearchCustom(val);
                    }
                  }}
                >
                  {RESEARCH_MODEL_PRESETS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                  <option value="__custom__">自定义模型名称</option>
                </select>
                {researchPreset === "__custom__" && (
                  <input
                    aria-label="自定义联网术语研究模型"
                    type="text"
                    className="text-input"
                    value={researchCustom}
                    onChange={(e) => setResearchCustom(e.target.value)}
                  />
                )}
              </div>
            </div>

            <div className="onboarding-actions onboarding-actions-split">
              <button
                type="button"
                className="btn"
                disabled={submitting}
                onClick={() => {
                  setErrorMessage("");
                  setStep(1);
                }}
              >
                上一步
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting}
                onClick={() => void handleFinish()}
              >
                {submitting ? "正在进入..." : "完成并进入主界面"}
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
