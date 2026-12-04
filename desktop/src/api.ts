/** 与 Python FastAPI 后端通信的 HTTP 与 WebSocket 客户端。 */

import type {
  AppConfig,
  GlossaryDocument,
  PublicConfigResponse,
  TranscriptEntry,
  TranscriptHistoryItem,
  WindowTarget,
} from "./types";

const DEFAULT_BACKEND_URL = "http://127.0.0.1:18765";

/**
 * 解析当前环境下的后端基础 URL（优先使用 Electron 注入地址）。
 */
export async function resolveBackendUrl(): Promise<string> {
  if (typeof window !== "undefined" && window.fltDesktop?.getBackendUrl) {
    try {
      return await window.fltDesktop.getBackendUrl();
    } catch {
      return DEFAULT_BACKEND_URL;
    }
  }
  return import.meta.env.VITE_BACKEND_URL || DEFAULT_BACKEND_URL;
}

/**
 * 执行 JSON HTTP 请求并在非 2xx 响应时抛出可读错误。
 */
async function requestJson<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    let detail = `请求失败 (${response.status})`;
    try {
      const data = (await response.json()) as { detail?: string };
      if (data.detail) {
        detail = data.detail;
      }
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new Error(detail);
  }
  return (await response.json()) as T;
}

/**
 * 创建绑定指定后端地址的 API 操作集合。
 */
export function createBackendApi(baseUrl: string) {
  return {
    getHealth: () =>
      requestJson<{ status: string; running: boolean; audio_mode: string; test_mode: boolean }>(
        baseUrl,
        "/api/health",
      ),
    getWindows: () => requestJson<{ windows: WindowTarget[] }>(baseUrl, "/api/windows"),
    getConfig: () => requestJson<PublicConfigResponse>(baseUrl, "/api/config"),
    patchConfig: (
      patch: Partial<Omit<AppConfig, "overlay">> & {
        api_key?: string;
        overlay?: Partial<AppConfig["overlay"]>;
      },
    ) =>
      requestJson<PublicConfigResponse>(baseUrl, "/api/config", {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    startSession: () =>
      requestJson<{ running: boolean; session_stem: string; audio_mode: string }>(
        baseUrl,
        "/api/session/start",
        { method: "POST" },
      ),
    stopSession: () =>
      requestJson<{ running: boolean }>(baseUrl, "/api/session/stop", { method: "POST" }),
    getGlossaries: () => requestJson<{ glossaries: GlossaryDocument[] }>(baseUrl, "/api/glossaries"),
    importGlossary: (filename: string, content: string, target_language?: string) =>
      requestJson<{ glossaries: GlossaryDocument[] }>(baseUrl, "/api/glossaries/import", {
        method: "POST",
        body: JSON.stringify({ filename, content, target_language }),
      }),
    toggleGlossary: (filename: string, enabled: boolean) =>
      requestJson<{ glossaries: GlossaryDocument[] }>(baseUrl, "/api/glossaries/toggle", {
        method: "POST",
        body: JSON.stringify({ filename, enabled }),
      }),
    addTerm: (source_term: string, target_term: string, target_language?: string) =>
      requestJson<{ glossaries: GlossaryDocument[] }>(baseUrl, "/api/glossaries/term", {
        method: "POST",
        body: JSON.stringify({ source_term, target_term, target_language }),
      }),
    deleteTerm: (filename: string, source_term: string) =>
      requestJson<{ glossaries: GlossaryDocument[] }>(baseUrl, "/api/glossaries/term", {
        method: "DELETE",
        body: JSON.stringify({ filename, source_term }),
      }),
    getTranscripts: () =>
      requestJson<{ current_stem: string; entries: TranscriptEntry[]; sessions: unknown[] }>(
        baseUrl,
        "/api/transcripts",
      ),
    openTranscriptsDir: () =>
      requestJson<{ path: string }>(baseUrl, "/api/transcripts/open-dir", { method: "POST" }),
    openSystemDir: (target: "root" | "transcripts" | "glossaries") =>
      requestJson<{ ok: boolean; path: string }>(baseUrl, "/api/system/open-dir", {
        method: "POST",
        body: JSON.stringify({ target }),
      }),
    clearCurrentTranscripts: () =>
      requestJson<{ cleared: boolean }>(baseUrl, "/api/transcripts/clear", { method: "POST" }),
    getTranscriptHistory: () =>
      requestJson<{ sessions: TranscriptHistoryItem[] }>(baseUrl, "/api/transcripts/history"),
    locateTranscriptHistory: (stem: string) =>
      requestJson<{ path: string }>(
        baseUrl,
        `/api/transcripts/history/${encodeURIComponent(stem)}/locate`,
        { method: "POST" },
      ),
    openTranscriptHistory: (stem: string) =>
      requestJson<{ path: string }>(
        baseUrl,
        `/api/transcripts/history/${encodeURIComponent(stem)}/open`,
        { method: "POST" },
      ),
    deleteTranscriptHistory: (stem: string) =>
      requestJson<{ deleted: boolean; sessions: TranscriptHistoryItem[] }>(
        baseUrl,
        `/api/transcripts/history/${encodeURIComponent(stem)}`,
        { method: "DELETE" },
      ),
    shutdownBackend: () =>
      requestJson<{ ok: boolean }>(baseUrl, "/api/system/shutdown", { method: "POST" }),
    buildWsUrl: () => `${baseUrl.replace(/^http/, "ws")}/ws/live`,
  };
}
