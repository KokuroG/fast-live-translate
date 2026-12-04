"""FastAPI 控制接口与实时字幕 WebSocket 广播服务。"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from flt_backend.audio.capture_manager import AudioCaptureManager
from flt_backend.audio.window_enumerator import list_audio_target_windows
from flt_backend.config import ConfigManager
from flt_backend.glossary.glossary_store import GlossaryStore
from flt_backend.live.live_translator import LiveTranslatorEngine
from flt_backend.research.term_researcher import TermResearcher
from flt_backend.storage.transcript_store import TranscriptStore

logger = logging.getLogger(__name__)


class ImportGlossaryRequest(BaseModel):
    """导入外部术语库文件的请求体。"""

    filename: str
    content: str
    target_language: str | None = None


class ToggleGlossaryRequest(BaseModel):
    """切换术语库启用状态的请求体。"""

    filename: str
    enabled: bool


class ManualTermRequest(BaseModel):
    """手工添加或更新单条术语的请求体。"""

    source_term: str
    target_term: str
    target_language: str | None = None
    filename: str = "custom-glossary.txt"


class DeleteTermRequest(BaseModel):
    """删除单条术语的请求体。"""

    filename: str
    source_term: str


class OpenDirRequest(BaseModel):
    """打开系统数据或配置目录的请求体。"""

    target: str


class SampleEmitRequest(BaseModel):
    """测试模式下触发模拟字幕与自动术语流程的请求体。"""

    source_text: str = "We are playing Elden Ring Nightreign with Kuzuha today!"
    translated_text: str = "我们今天和葛叶一起玩《艾尔登法环：黑夜君临》！"
    topic: str = "游戏直播：艾尔登法环合作联机"
    auto_term_source: str = "Nightreign"
    auto_term_target: str = "黑夜君临"


class RuntimeContainer:
    """集中管理后端各子系统生命周期与 WebSocket 连接池。"""

    def __init__(self, project_root: Path | None = None) -> None:
        """初始化所有核心服务组件。"""
        self.config_manager = ConfigManager(project_root=project_root)
        self.transcript_store = TranscriptStore(self.config_manager.transcripts_dir)
        self.glossary_store = GlossaryStore(self.config_manager.glossaries_dir)
        self.glossary_store.ensure_example_glossary(
            self.config_manager.project_root / "example-glossary.txt"
        )

        self._ws_clients: set[WebSocket] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._audio_queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=40)

        native_exe = (
            self.config_manager.project_root
            / "backend"
            / "native"
            / "ProcessAudioCapture"
            / "bin"
            / "Release"
            / "net8.0-windows"
            / "ProcessAudioCapture.exe"
        )
        self.capture_manager = AudioCaptureManager(
            native_exe_path=native_exe if native_exe.exists() else None,
            on_level=self._on_audio_level,
        )

        self.live_engine = LiveTranslatorEngine(
            translator_md_path=self.config_manager.project_root / "TRANSLATOR.md",
            glossary_store=self.glossary_store,
            transcript_store=self.transcript_store,
            on_event=self.broadcast,
            on_final_entry=self._on_final_entry,
        )

        self.term_researcher = TermResearcher(
            translator_md_path=self.config_manager.project_root / "TRANSLATOR.md",
            transcript_store=self.transcript_store,
            glossary_store=self.glossary_store,
            get_config=lambda: self.config_manager.config,
            update_topic=lambda topic: self.config_manager.update({"detected_topic": topic}),
            on_event=self.broadcast,
            on_glossary_changed=self._on_glossary_auto_changed,
        )

    def _on_audio_level(self, level: float) -> None:
        """由采集线程回调，向前端节流推送实时音频能量电平。"""
        if self._loop and not self._loop.is_closed():
            self._loop.call_soon_threadsafe(
                lambda: asyncio.create_task(
                    self.broadcast({"type": "audio.level", "level": round(level, 3)})
                )
            )

    async def _on_final_entry(self, entry: Any) -> None:
        """每句字幕定稿落盘后投递至后台术语研究队列。"""
        await self.term_researcher.enqueue_entry(entry)

    def _on_glossary_auto_changed(self) -> None:
        """当后台生成新术语且开启自动同步时，触发实时会话平滑重载。"""
        if self.live_engine.is_running:
            self.live_engine.request_reload()

    async def broadcast(self, payload: dict[str, Any]) -> None:
        """向所有活跃的 WebSocket 客户端广播 JSON 事件。"""
        dead: list[WebSocket] = []
        for ws in list(self._ws_clients):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._ws_clients.discard(ws)

    async def start_session(self) -> dict[str, Any]:
        """校验密钥并启动音频采集、实时听译及后台术语研究服务。"""
        cfg = self.config_manager.config
        api_key = self.config_manager.get_api_key()
        test_mode = os.getenv("FLT_TEST_MODE") == "1"
        if not api_key and not test_mode:
            raise HTTPException(
                status_code=400,
                detail="请先在引擎配置中填写 Gemini API 密钥或设置环境变量 GEMINI_API_KEY。",
            )

        self._loop = asyncio.get_running_loop()
        while not self._audio_queue.empty():
            with contextlib.suppress(asyncio.QueueEmpty):
                self._audio_queue.get_nowait()

        stem = self.transcript_store.start_session(cfg.target_language)
        if not test_mode:
            self.capture_manager.start(
                loop=self._loop,
                output_queue=self._audio_queue,
                target_pid=cfg.target_pid,
                audio_mode=cfg.audio_mode,
            )
            self.term_researcher.start(api_key=api_key)
            self.live_engine.start(
                api_key=api_key,
                audio_queue=self._audio_queue,
                get_config=lambda: self.config_manager.config,
            )
        await self.broadcast(
            {
                "type": "session.status",
                "status": "running",
                "session_stem": stem,
                "audio_mode": self.capture_manager.active_mode,
            }
        )
        return {
            "running": True,
            "session_stem": stem,
            "audio_mode": self.capture_manager.active_mode,
        }

    async def stop_session(self) -> dict[str, Any]:
        """停止全部采集、翻译与后台研究任务。"""
        self.capture_manager.stop()
        await self.live_engine.stop()
        await self.term_researcher.stop()
        await self.broadcast({"type": "session.status", "status": "stopped"})
        return {"running": False}


def create_app(project_root: Path | None = None) -> FastAPI:
    """创建并配置 FastAPI 应用实例。

    参数:
        project_root: 可选项目根目录，用于测试注入临时工作区。

    返回:
        配置完成的 FastAPI 实例。
    """
    runtime = RuntimeContainer(project_root=project_root)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        """管理应用启动与退出时的资源清理。"""
        yield
        await runtime.stop_session()

    app = FastAPI(title="Fast-live-Translate Backend", version="0.1.0", lifespan=lifespan)
    app.state.runtime = runtime

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        """返回后端健康状态与当前运行标识。"""
        return {
            "status": "ok",
            "running": runtime.live_engine.is_running,
            "audio_mode": runtime.capture_manager.active_mode,
            "test_mode": os.getenv("FLT_TEST_MODE") == "1",
        }

    @app.get("/api/windows")
    async def get_windows() -> dict[str, Any]:
        """枚举当前桌面可供录制的音频目标窗口。"""
        items = [w.to_dict() for w in list_audio_target_windows()]
        return {"windows": items}

    @app.get("/api/config")
    async def get_config() -> dict[str, Any]:
        """获取当前脱敏后的运行配置与支持语种列表。"""
        return runtime.config_manager.get_public_status()

    @app.patch("/api/config")
    async def patch_config(patch: dict[str, Any]) -> dict[str, Any]:
        """增量更新应用配置与 API 密钥，并在需要时同步通知运行中的会话。"""
        api_key = patch.pop("api_key", None)
        if isinstance(api_key, str) and api_key.strip():
            runtime.config_manager.set_api_key(api_key)

        prev_cfg = runtime.config_manager.config
        updated = runtime.config_manager.update(patch) if patch else prev_cfg
        public_status = runtime.config_manager.get_public_status()
        await runtime.broadcast({"type": "config.updated", **public_status})

        if runtime.live_engine.is_running and (
            prev_cfg.target_language != updated.target_language
            or prev_cfg.echo_target_language != updated.echo_target_language
            or prev_cfg.live_model != updated.live_model
        ):
            runtime.live_engine.request_reload()

        if runtime.live_engine.is_running and (
            prev_cfg.target_pid != updated.target_pid
            or prev_cfg.audio_mode != updated.audio_mode
        ):
            loop = asyncio.get_running_loop()
            runtime.capture_manager.start(
                loop=loop,
                output_queue=runtime._audio_queue,
                target_pid=updated.target_pid,
                audio_mode=updated.audio_mode,
            )

        return public_status

    @app.post("/api/session/start")
    async def start_session() -> dict[str, Any]:
        """启动实时听译会话。"""
        return await runtime.start_session()

    @app.post("/api/session/stop")
    async def stop_session() -> dict[str, Any]:
        """停止实时听译会话。"""
        return await runtime.stop_session()

    @app.get("/api/glossaries")
    async def list_glossaries() -> dict[str, Any]:
        """返回全部本地术语库及词条。"""
        return {"glossaries": runtime.glossary_store.list_glossaries()}

    @app.post("/api/glossaries/import")
    async def import_glossary(req: ImportGlossaryRequest) -> dict[str, Any]:
        """导入外部术语库文件。"""
        lang = req.target_language or runtime.config_manager.config.target_language
        imported = runtime.glossary_store.import_glossary(
            filename=req.filename,
            content=req.content,
            target_language=lang,
        )
        glossaries = runtime.glossary_store.list_glossaries()
        await runtime.broadcast({"type": "glossary.updated", "glossaries": glossaries})
        if runtime.config_manager.config.auto_sync_glossary and runtime.live_engine.is_running:
            runtime.live_engine.request_reload()
        return {"imported": imported, "glossaries": glossaries}

    @app.post("/api/glossaries/toggle")
    async def toggle_glossary(req: ToggleGlossaryRequest) -> dict[str, Any]:
        """切换指定术语库文件的启用或禁用状态。"""
        glossaries = runtime.glossary_store.set_file_enabled(req.filename, req.enabled)
        await runtime.broadcast({"type": "glossary.updated", "glossaries": glossaries})
        if runtime.config_manager.config.auto_sync_glossary and runtime.live_engine.is_running:
            runtime.live_engine.request_reload()
        return {"glossaries": glossaries}

    @app.post("/api/glossaries/term")
    async def add_term(req: ManualTermRequest) -> dict[str, Any]:
        """手工添加或更新一条术语词条。"""
        lang = req.target_language or runtime.config_manager.config.target_language
        doc = runtime.glossary_store.add_manual_term(
            source_term=req.source_term,
            target_term=req.target_term,
            target_language=lang,
            filename=req.filename,
        )
        glossaries = runtime.glossary_store.list_glossaries()
        await runtime.broadcast({"type": "glossary.updated", "glossaries": glossaries})
        if runtime.config_manager.config.auto_sync_glossary and runtime.live_engine.is_running:
            runtime.live_engine.request_reload()
        return {"glossary": doc, "glossaries": glossaries}

    @app.delete("/api/glossaries/term")
    async def delete_term(req: DeleteTermRequest) -> dict[str, Any]:
        """从指定术语库中删除词条。"""
        runtime.glossary_store.remove_term(req.filename, req.source_term)
        glossaries = runtime.glossary_store.list_glossaries()
        await runtime.broadcast({"type": "glossary.updated", "glossaries": glossaries})
        return {"glossaries": glossaries}

    @app.get("/api/transcripts")
    async def get_transcripts() -> dict[str, Any]:
        """获取当前会话最近字幕与历史会话文件列表。"""
        return {
            "current_stem": runtime.transcript_store.current_session_stem,
            "entries": [e.to_dict() for e in runtime.transcript_store.get_recent_entries(limit=300)],
            "sessions": runtime.transcript_store.list_transcript_files(),
        }

    @app.post("/api/transcripts/open-dir")
    async def open_transcripts_dir() -> dict[str, str]:
        """在系统文件管理器中打开字幕保存目录。"""
        target_dir = runtime.config_manager.transcripts_dir
        target_dir.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(str(target_dir))  # type: ignore[attr-defined]
        return {"path": str(target_dir)}

    @app.post("/api/transcripts/clear")
    async def clear_current_transcripts() -> dict[str, Any]:
        """清空内存中当前实时译文并广播清空事件（保留磁盘已保存历史文件）。"""
        runtime.transcript_store.clear_current_entries()
        await runtime.broadcast({"type": "subtitle.cleared"})
        return {"cleared": True}

    @app.get("/api/transcripts/history")
    async def get_transcript_history() -> dict[str, Any]:
        """返回字幕目录中全部历史会话文件列表。"""
        return {"sessions": runtime.transcript_store.list_transcript_files()}

    @app.post("/api/transcripts/history/{stem}/locate")
    async def locate_transcript_history(stem: str) -> dict[str, str]:
        """在系统文件管理器中定位并选中指定历史字幕文件。"""
        file_path = runtime.transcript_store.resolve_history_file(stem, prefer_txt=True)
        if file_path is None:
            raise HTTPException(status_code=404, detail="未找到对应的翻译历史文件")
        if sys.platform == "win32":
            subprocess.Popen(["explorer", "/select,", str(file_path)])
        return {"path": str(file_path)}

    @app.post("/api/transcripts/history/{stem}/open")
    async def open_transcript_history(stem: str) -> dict[str, str]:
        """使用系统默认关联程序打开指定历史字幕文件。"""
        file_path = runtime.transcript_store.resolve_history_file(stem, prefer_txt=True)
        if file_path is None:
            raise HTTPException(status_code=404, detail="未找到对应的翻译历史文件")
        if sys.platform == "win32":
            os.startfile(str(file_path))  # type: ignore[attr-defined]
        return {"path": str(file_path)}

    @app.delete("/api/transcripts/history/{stem}")
    async def delete_transcript_history(stem: str) -> dict[str, Any]:
        """删除指定历史字幕文件集合（jsonl/txt/srt）并返回最新列表。"""
        deleted = runtime.transcript_store.delete_history(stem)
        if not deleted:
            raise HTTPException(status_code=404, detail="未找到对应的翻译历史文件")
        return {
            "deleted": True,
            "sessions": runtime.transcript_store.list_transcript_files(),
        }

    @app.post("/api/system/shutdown")
    async def shutdown_backend() -> dict[str, Any]:
        """同步停止听译会话、刷新保存字幕文件并触发后端服务优雅退出。"""
        await runtime.stop_session()
        flushed = runtime.transcript_store.flush_current_session()

        uvicorn_server = getattr(app.state, "uvicorn_server", None)
        if uvicorn_server is not None:
            async def _delayed_exit() -> None:
                await asyncio.sleep(0.15)
                uvicorn_server.should_exit = True

            asyncio.create_task(_delayed_exit())

        return {"ok": True, "flushed": flushed}

    @app.get("/api/system/paths")
    async def get_system_paths() -> dict[str, str]:
        """返回应用根目录、配置文件及字幕与术语库目录的绝对路径。"""
        cm = runtime.config_manager
        return {
            "root": str(cm.project_root),
            "env_path": str(cm.env_path),
            "translator_path": str(cm.project_root / "TRANSLATOR.md"),
            "transcripts_dir": str(cm.transcripts_dir),
            "glossaries_dir": str(cm.glossaries_dir),
            "state_dir": str(cm.state_dir),
        }

    @app.post("/api/system/open-dir")
    async def open_system_dir(req: OpenDirRequest) -> dict[str, Any]:
        """在系统文件管理器中打开指定的配置、字幕历史或术语库目录。"""
        cm = runtime.config_manager
        target_map = {
            "root": cm.project_root,
            "transcripts": cm.transcripts_dir,
            "glossaries": cm.glossaries_dir,
        }
        target_dir = target_map.get(req.target)
        if target_dir is None:
            raise HTTPException(status_code=400, detail="不支持的目标目录类型")
        target_dir.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32" and os.getenv("FLT_TEST_MODE") != "1":
            os.startfile(str(target_dir))  # noqa: S606
        return {"ok": True, "path": str(target_dir)}

    @app.post("/api/test/emit-sample")
    async def emit_sample(req: SampleEmitRequest) -> dict[str, Any]:
        """仅在 FLT_TEST_MODE=1 时允许调用，用于验证实时字幕渲染、落盘与自动术语生成。"""
        if os.getenv("FLT_TEST_MODE") != "1":
            raise HTTPException(status_code=403, detail="仅在测试模式下可用")

        cfg = runtime.config_manager.config
        await runtime.broadcast(
            {
                "type": "subtitle.delta",
                "source_text": req.source_text,
                "translated_text": req.translated_text[: max(4, len(req.translated_text) // 2)],
            }
        )
        entry = runtime.transcript_store.append_sentence(
            source_text=req.source_text,
            translated_text=req.translated_text,
            target_language=cfg.target_language,
            topic=req.topic,
        )
        await runtime.broadcast({"type": "subtitle.final", "entry": entry.to_dict()})

        if cfg.topic_detection_enabled and req.topic:
            runtime.config_manager.update({"detected_topic": req.topic})
            await runtime.broadcast({"type": "topic.updated", "topic": req.topic})

        if cfg.web_research_enabled and req.auto_term_source and req.auto_term_target:
            filename, _ = runtime.glossary_store.upsert_autogenerated_terms(
                [
                    {
                        "source_term": req.auto_term_source,
                        "target_term": req.auto_term_target,
                        "target_language": cfg.target_language,
                        "category": "game",
                        "confidence": 0.95,
                        "context_note": "自动识别并核验的专有名词",
                    }
                ]
            )
            glossaries = runtime.glossary_store.list_glossaries()
            await runtime.broadcast(
                {
                    "type": "glossary.updated",
                    "filename": filename,
                    "glossaries": glossaries,
                }
            )
        return {"entry": entry.to_dict()}

    @app.websocket("/ws/live")
    async def ws_live(websocket: WebSocket) -> None:
        """建立实时控制与字幕流 WebSocket 长连接。"""
        await websocket.accept()
        runtime._ws_clients.add(websocket)
        try:
            await websocket.send_json(
                {
                    "type": "init.snapshot",
                    "running": runtime.live_engine.is_running,
                    **runtime.config_manager.get_public_status(),
                    "glossaries": runtime.glossary_store.list_glossaries(),
                    "entries": [
                        e.to_dict() for e in runtime.transcript_store.get_recent_entries(limit=200)
                    ],
                }
            )
            while True:
                # 保持连接活跃并接收前端心跳
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            runtime._ws_clients.discard(websocket)

    return app
