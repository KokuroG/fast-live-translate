"""基于 Gemini Live API 实时翻译模型的流式听译核心引擎。"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from pathlib import Path
from typing import Any, Awaitable, Callable

from flt_backend.config import AppConfig
from flt_backend.glossary.glossary_store import GlossaryStore
from flt_backend.live.prompt_loader import (
    load_prompt_templates,
    render_live_system_instruction,
)
from flt_backend.storage.transcript_store import TranscriptEntry, TranscriptStore

logger = logging.getLogger(__name__)

_SENTENCE_END_RE = re.compile(r"[。！？.!?…]+[\"”’」』）)]*$")
_SILENCE_FINALIZE_SEC = 1.2


def _build_live_connect_config(
    types_mod: Any,
    target_language_code: str,
    echo_target_language: bool,
    system_instruction: str,
    resumption_handle: str | None = None,
    enable_optional_session_features: bool = True,
) -> Any:
    """构造 Gemini Live Translate 会话配置对象。

    参数:
        types_mod: google.genai.types 模块引用。
        target_language_code: 目标翻译语言代码。
        echo_target_language: 当输入已是目标语言时是否回声输出。
        system_instruction: 动态渲染后的系统提示词。
        resumption_handle: 可选会话续接令牌。
        enable_optional_session_features: 是否附带上下文压缩与续接等可选字段。

    返回:
        LiveConnectConfig 实例。
    """
    kwargs: dict[str, Any] = {
        "response_modalities": ["AUDIO"],
        "input_audio_transcription": types_mod.AudioTranscriptionConfig(),
        "output_audio_transcription": types_mod.AudioTranscriptionConfig(),
        "translation_config": types_mod.TranslationConfig(
            target_language_code=target_language_code,
            echo_target_language=echo_target_language,
        ),
        "system_instruction": system_instruction,
    }

    if enable_optional_session_features:
        if hasattr(types_mod, "ContextWindowCompressionConfig") and hasattr(
            types_mod, "SlidingWindow"
        ):
            kwargs["context_window_compression"] = types_mod.ContextWindowCompressionConfig(
                sliding_window=types_mod.SlidingWindow()
            )
        if hasattr(types_mod, "SessionResumptionConfig"):
            kwargs["session_resumption"] = types_mod.SessionResumptionConfig(
                handle=resumption_handle
            )

    return types_mod.LiveConnectConfig(**kwargs)


class LiveTranslatorEngine:
    """管理 Gemini Live Translate WebSocket 长连接、增量字幕分句与平滑重连。"""

    def __init__(
        self,
        translator_md_path: Path,
        glossary_store: GlossaryStore,
        transcript_store: TranscriptStore,
        on_event: Callable[[dict[str, Any]], Awaitable[None]],
        on_final_entry: Callable[[TranscriptEntry], Awaitable[None]] | None = None,
    ) -> None:
        """初始化实时翻译引擎。

        参数:
            translator_md_path: TRANSLATOR.md 提示词路径。
            glossary_store: 术语库存储管理器。
            transcript_store: 字幕实时落盘器。
            on_event: 向前端 WebSocket 广播事件的异步回调。
            on_final_entry: 当某句翻译定稿并落盘后触发的异步回调（用于驱动后台术语研究）。
        """
        self.translator_md_path = translator_md_path
        self.glossary_store = glossary_store
        self.transcript_store = transcript_store
        self.on_event = on_event
        self.on_final_entry = on_final_entry

        self._stop_event = asyncio.Event()
        self._reload_event = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._resumption_handle: str | None = None

        self._draft_source = ""
        self._draft_translated = ""
        self._last_chunk_ts = 0.0

    @property
    def is_running(self) -> bool:
        """返回当前实时翻译协程是否处于运行状态。"""
        return self._task is not None and not self._task.done()

    def start(
        self,
        api_key: str,
        audio_queue: asyncio.Queue[bytes],
        get_config: Callable[[], AppConfig],
    ) -> None:
        """启动实时翻译后台异步任务。

        参数:
            api_key: Gemini API 密钥。
            audio_queue: 接收 16kHz 16-bit mono 100ms PCM 音频块的异步队列。
            get_config: 获取最新应用配置的回调函数。
        """
        if self.is_running:
            return
        self._stop_event.clear()
        self._reload_event.clear()
        self._resumption_handle = None
        self._draft_source = ""
        self._draft_translated = ""
        self._task = asyncio.create_task(
            self._run_loop(api_key=api_key, audio_queue=audio_queue, get_config=get_config),
            name="flt-live-translator",
        )

    async def stop(self) -> None:
        """停止实时翻译任务并刷新未落盘的尾部草稿字幕。"""
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None
        await self._finalize_pending_draft(force=True, config=None)

    def request_reload(self) -> None:
        """请求在安全停顿点平滑重建 Live 会话以注入最新术语表或配置。"""
        self._reload_event.set()

    async def _finalize_pending_draft(
        self,
        force: bool,
        config: AppConfig | None,
    ) -> None:
        """将已积累的增量字幕定稿并实时保存至文件，同时推送 subtitle.final 事件。"""
        translated = self._draft_translated.strip()
        source = self._draft_source.strip()
        if not translated:
            return
        if not force and not _SENTENCE_END_RE.search(translated):
            return

        target_lang = config.target_language if config else "zh-CN"
        topic = config.detected_topic if config else ""

        self._draft_translated = ""
        self._draft_source = ""

        entry, merged = self.transcript_store.append_or_merge_sentence(
            source_text=source,
            translated_text=translated,
            target_language=target_lang,
            topic=topic,
            allow_merge=config.sentence_merge_enabled if config else True,
        )
        event_type = "subtitle.updated" if merged else "subtitle.final"
        await self.on_event({"type": event_type, "entry": entry.to_dict()})
        if self.on_final_entry is not None:
            await self.on_final_entry(entry)

    async def _run_loop(
        self,
        api_key: str,
        audio_queue: asyncio.Queue[bytes],
        get_config: Callable[[], AppConfig],
    ) -> None:
        """外层重连循环，支持可选配置降级、GoAway 续接及术语热更新重连。"""
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
        use_optional_features = True

        while not self._stop_event.is_set():
            config = get_config()
            live_tpl, _ = load_prompt_templates(self.translator_md_path)
            glossary_block = self.glossary_store.format_for_prompt(config.target_language)
            system_instruction = render_live_system_instruction(
                template=live_tpl,
                target_language_code=config.target_language,
                detected_topic=config.detected_topic,
                glossary_block=glossary_block,
            )

            live_cfg = _build_live_connect_config(
                types_mod=types,
                target_language_code=config.target_language,
                echo_target_language=config.echo_target_language,
                system_instruction=system_instruction,
                resumption_handle=self._resumption_handle,
                enable_optional_session_features=use_optional_features,
            )

            try:
                await self.on_event({"type": "session.status", "status": "connecting"})
                async with client.aio.live.connect(
                    model=config.live_model,
                    config=live_cfg,
                ) as session:
                    self._reload_event.clear()
                    await self.on_event({"type": "session.status", "status": "running"})
                    await self._run_session(session, types, audio_queue, get_config)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                msg = str(exc)
                logger.warning("Live 会话异常中断: %s", msg)
                if use_optional_features and any(
                    token in msg.lower()
                    for token in ("compression", "resumption", "invalid", "unsupported")
                ):
                    use_optional_features = False
                    logger.info("已自动降级 Live 可选会话参数并准备重连")
                await self.on_event({"type": "session.error", "message": msg})
                if not self._stop_event.is_set():
                    await asyncio.sleep(1.0)

    async def _run_session(
        self,
        session: Any,
        types_mod: Any,
        audio_queue: asyncio.Queue[bytes],
        get_config: Callable[[], AppConfig],
    ) -> None:
        """并发执行音频推送、服务端事件接收与静默超时分句定稿。"""
        loop = asyncio.get_running_loop()
        session_end = asyncio.Event()

        async def _send_audio() -> None:
            while not self._stop_event.is_set() and not session_end.is_set():
                try:
                    chunk = await asyncio.wait_for(audio_queue.get(), timeout=0.25)
                except asyncio.TimeoutError:
                    if self._reload_event.is_set() and not self._draft_translated.strip():
                        session_end.set()
                        break
                    continue
                await session.send_realtime_input(
                    audio=types_mod.Blob(data=chunk, mime_type="audio/pcm;rate=16000")
                )

        async def _receive_events() -> None:
            async for response in session.receive():
                if self._stop_event.is_set():
                    break

                resumption = getattr(response, "session_resumption_update", None)
                if resumption and getattr(resumption, "resumable", False):
                    new_handle = getattr(resumption, "new_handle", None)
                    if new_handle:
                        self._resumption_handle = new_handle

                if getattr(response, "go_away", None) is not None:
                    logger.info("收到服务端 GoAway 信号，准备无缝重连")
                    session_end.set()
                    break

                content = getattr(response, "server_content", None)
                if not content:
                    continue

                cfg = get_config()
                changed = False

                input_tx = getattr(content, "input_transcription", None)
                if input_tx and getattr(input_tx, "text", None):
                    self._draft_source += input_tx.text
                    changed = True

                output_tx = getattr(content, "output_transcription", None)
                if output_tx and getattr(output_tx, "text", None):
                    self._draft_translated += output_tx.text
                    self._last_chunk_ts = loop.time()
                    changed = True

                model_turn = getattr(content, "model_turn", None)
                if model_turn and getattr(model_turn, "parts", None):
                    for part in model_turn.parts:
                        if getattr(part, "text", None):
                            self._draft_translated += part.text
                            self._last_chunk_ts = loop.time()
                            changed = True
                        elif (
                            cfg.audio_playback_enabled
                            and getattr(part, "inline_data", None)
                            and getattr(part.inline_data, "data", None)
                        ):
                            # 仅在用户开启译文播报时处理音频块；默认丢弃以最小化内存与延迟
                            pass

                if changed and self._draft_translated.strip():
                    await self.on_event(
                        {
                            "type": "subtitle.delta",
                            "source_text": self._draft_source.strip(),
                            "translated_text": self._draft_translated.strip(),
                        }
                    )

                turn_done = bool(
                    getattr(content, "turn_complete", False)
                    or getattr(content, "generation_complete", False)
                )
                if turn_done:
                    await self._finalize_pending_draft(force=True, config=cfg)
                    if self._reload_event.is_set():
                        session_end.set()
                        break
                elif _SENTENCE_END_RE.search(self._draft_translated.strip()):
                    await self._finalize_pending_draft(force=False, config=cfg)
                    if self._reload_event.is_set():
                        session_end.set()
                        break

        async def _silence_watcher() -> None:
            while not self._stop_event.is_set() and not session_end.is_set():
                await asyncio.sleep(0.3)
                if (
                    self._draft_translated.strip()
                    and self._last_chunk_ts > 0
                    and (loop.time() - self._last_chunk_ts) >= _SILENCE_FINALIZE_SEC
                ):
                    await self._finalize_pending_draft(force=True, config=get_config())
                    if self._reload_event.is_set():
                        session_end.set()
                        break

        tasks = [
            asyncio.create_task(_send_audio(), name="flt-send-audio"),
            asyncio.create_task(_receive_events(), name="flt-recv-events"),
            asyncio.create_task(_silence_watcher(), name="flt-silence-watch"),
        ]
        try:
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await t
            for t in done:
                exc = t.exception()
                if exc and not isinstance(exc, asyncio.CancelledError):
                    raise exc
        finally:
            await self._finalize_pending_draft(force=True, config=get_config())
