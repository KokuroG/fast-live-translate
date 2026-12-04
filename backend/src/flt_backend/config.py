"""后端配置管理、环境变量读写与持久化模块。"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv, set_key
from pydantic import BaseModel, Field

SUPPORTED_LANGUAGES: dict[str, str] = {
    "zh-CN": "中文（普通话）",
    "en": "英语",
    "ja": "日语",
    "ko": "韩语",
    "fr": "法语",
    "ru": "俄语",
    "ar": "阿拉伯语",
    "es": "西班牙语",
}

LanguageCode = Literal["zh-CN", "en", "ja", "ko", "fr", "ru", "ar", "es"]
SourceLanguageCode = Literal["auto", "zh-CN", "en", "ja", "ko", "fr", "ru", "ar", "es"]
AudioMode = Literal["process_loopback", "system_loopback"]


def resolve_project_root() -> Path:
    """定位项目根目录路径。

    优先读取环境变量 `FLT_PROJECT_ROOT`；未设置时向上查找包含 `backend` 目录的项目根目录，
    若在打包或特殊目录结构下未命中，则回退至当前工作目录。
    """
    env_root = os.getenv("FLT_PROJECT_ROOT", "").strip()
    if env_root:
        return Path(env_root).resolve()
    current = Path(__file__).resolve()
    for parent in current.parents:
        if (parent / "TRANSLATOR.md").exists() or (parent / "backend").is_dir():
            if (parent / "backend").is_dir():
                return parent
    return Path.cwd()


class OverlaySettings(BaseModel):
    """透明悬浮字幕窗口样式与交互配置模型。"""

    visible: bool = True
    click_through: bool = False
    opacity: float = Field(default=0.78, ge=0.2, le=0.98)
    font_size: int = Field(default=24, ge=14, le=48)
    max_lines: int = Field(default=3, ge=1, le=8)
    show_bilingual: bool = True
    x: int | None = None
    y: int | None = None
    width: int = Field(default=780, ge=360, le=1920)
    height: int = Field(default=240, ge=140, le=900)


class AppConfig(BaseModel):
    """全局应用配置模型，所有可调开关与模型参数均在此统一管理。"""

    source_language: SourceLanguageCode = "auto"
    target_language: LanguageCode = "zh-CN"
    live_model: str = "gemini-4-live-translate"
    research_model: str = "gemini-4-hydrogen"
    onboarding_completed: bool = False
    echo_target_language: bool = True
    audio_playback_enabled: bool = False
    audio_mode: AudioMode = "process_loopback"
    target_hwnd: int | None = None
    target_pid: int | None = None
    target_window_title: str = "系统默认音频输出"
    topic_detection_enabled: bool = True
    web_research_enabled: bool = True
    auto_sync_glossary: bool = True
    sentence_merge_enabled: bool = True
    sentence_optimize_enabled: bool = True
    detected_topic: str = ""
    research_batch_size: int = Field(default=3, ge=1, le=10)
    research_interval_sec: int = Field(default=8, ge=3, le=60)
    overlay: OverlaySettings = Field(default_factory=OverlaySettings)


class ConfigManager:
    """负责加载、保存应用配置及安全管理 Gemini API 密钥的管理器。"""

    def __init__(self, project_root: Path | None = None) -> None:
        """初始化配置管理器并加载本地持久化状态与环境变量。

        参数:
            project_root: 可选项目根目录，未指定时自动探测。
        """
        self.project_root = project_root or resolve_project_root()
        self.env_path = self.project_root / ".env"
        self.data_dir = self.project_root / "data"
        self.transcripts_dir = self.data_dir / "transcripts"
        self.glossaries_dir = self.data_dir / "glossaries"
        self.state_dir = self.data_dir / "state"
        self.config_path = self.state_dir / "config.json"

        for directory in (
            self.data_dir,
            self.transcripts_dir,
            self.glossaries_dir,
            self.state_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

        if self.env_path.exists():
            load_dotenv(self.env_path, override=False)

        self._config = self._load_config()

    def _load_config(self) -> AppConfig:
        """从本地 JSON 状态文件读取配置；不存在或损坏时返回默认配置。"""
        defaults = {
            "live_model": os.getenv("FLT_LIVE_MODEL", "gemini-4-live-translate"),
            "research_model": os.getenv("FLT_RESEARCH_MODEL", "gemini-4-hydrogen"),
        }
        if self.config_path.exists():
            try:
                raw = json.loads(self.config_path.read_text(encoding="utf-8"))
                merged = {**defaults, **raw}
                return AppConfig.model_validate(merged)
            except Exception:
                pass
        return AppConfig.model_validate(defaults)

    def save(self) -> None:
        """将当前内存中的配置原子写入本地状态文件。"""
        tmp_path = self.config_path.with_suffix(".tmp")
        tmp_path.write_text(
            self.config.model_dump_json(indent=2),
            encoding="utf-8",
        )
        tmp_path.replace(self.config_path)

    @property
    def config(self) -> AppConfig:
        """返回当前生效的配置对象。"""
        return self._config

    def update(self, patch: dict[str, Any]) -> AppConfig:
        """按增量字典更新配置并持久化到本地磁盘。

        参数:
            patch: 需要修改的配置字段键值对，支持嵌套 overlay 字段。

        返回:
            更新后的完整 AppConfig 对象。
        """
        current = self._config.model_dump()
        overlay_patch = patch.get("overlay")
        if isinstance(overlay_patch, dict):
            current["overlay"] = {**current["overlay"], **overlay_patch}
            patch = {k: v for k, v in patch.items() if k != "overlay"}
        current.update(patch)
        self._config = AppConfig.model_validate(current)
        self.save()
        return self._config

    def get_api_key(self) -> str:
        """从进程环境变量或项目 .env 文件中读取 Gemini API 密钥。"""
        if self.env_path.exists():
            load_dotenv(self.env_path, override=False)
        return os.getenv("GEMINI_API_KEY", "").strip()

    def set_api_key(self, api_key: str) -> None:
        """将用户输入的 Gemini API 密钥安全写入项目根目录 .env 并同步环境变量。

        参数:
            api_key: 新的 Gemini API 密钥字符串。
        """
        cleaned = api_key.strip()
        if not self.env_path.exists():
            self.env_path.write_text("", encoding="utf-8")
        set_key(str(self.env_path), "GEMINI_API_KEY", cleaned)
        os.environ["GEMINI_API_KEY"] = cleaned

    def get_public_status(self) -> dict[str, Any]:
        """生成可安全返回前端的配置视图，对 API 密钥进行脱敏处理并附带引导状态。"""
        key = self.get_api_key()
        masked = f"****{key[-4:]}" if len(key) >= 4 else ""
        env_exists = self.env_path.exists()
        needs_onboarding = (not env_exists) or (not self._config.onboarding_completed)
        return {
            "config": self._config.model_dump(),
            "api_key_configured": bool(key),
            "api_key_masked": masked,
            "env_exists": env_exists,
            "needs_onboarding": needs_onboarding,
            "supported_languages": [
                {"code": code, "name": name} for code, name in SUPPORTED_LANGUAGES.items()
            ],
        }
