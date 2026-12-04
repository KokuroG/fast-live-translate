"""基于 Gemini 4 Hydrogen 与 Google Search 的后台主题识别与术语自动生成模块。"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
from pathlib import Path
from typing import Any, Awaitable, Callable

from flt_backend.config import AppConfig
from flt_backend.glossary.glossary_store import GlossaryStore
from flt_backend.live.prompt_loader import load_prompt_templates
from flt_backend.storage.transcript_store import TranscriptEntry, TranscriptStore

logger = logging.getLogger(__name__)


def _extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """从模型文本输出中稳健提取 JSON 对象（兼容 Markdown 代码块包裹）。

    参数:
        raw_text: 模型返回的原始文本字符串。

    返回:
        解析成功后的字典对象；解析失败时返回 None。
    """
    cleaned = raw_text.strip()
    if not cleaned:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.DOTALL)
    candidate = fenced.group(1) if fenced else cleaned
    if not candidate.startswith("{"):
        brace_match = re.search(r"\{.*\}", candidate, re.DOTALL)
        if not brace_match:
            return None
        candidate = brace_match.group(0)
    try:
        parsed = json.loads(candidate)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


class TermResearcher:
    """独立后台协程，负责消费已保存字幕并调用 gemini-4-hydrogen 联网推断术语与主题。"""

    def __init__(
        self,
        translator_md_path: Path,
        transcript_store: TranscriptStore,
        glossary_store: GlossaryStore,
        get_config: Callable[[], AppConfig],
        update_topic: Callable[[str], None],
        on_event: Callable[[dict[str, Any]], Awaitable[None]],
        on_glossary_changed: Callable[[], None] | None = None,
    ) -> None:
        """初始化后台术语研究器。

        参数:
            translator_md_path: TRANSLATOR.md 文件路径。
            transcript_store: 字幕存储管理器。
            glossary_store: 术语库存储管理器。
            get_config: 读取最新应用配置的回调。
            update_topic: 更新配置中识别主题的回调。
            on_event: 向前端推送异步事件（topic.updated / glossary.updated / subtitle.corrected）的回调。
            on_glossary_changed: 当自动术语库新增词条且开启自动同步时触发的回调。
        """
        self.translator_md_path = translator_md_path
        self.transcript_store = transcript_store
        self.glossary_store = glossary_store
        self.get_config = get_config
        self.update_topic = update_topic
        self.on_event = on_event
        self.on_glossary_changed = on_glossary_changed

        self._queue: asyncio.Queue[TranscriptEntry] = asyncio.Queue(maxsize=100)
        self._stop_event = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._api_key = ""

    def start(self, api_key: str) -> None:
        """启动后台联网研究协程。"""
        if self._task is not None and not self._task.done():
            return
        self._api_key = api_key
        self._stop_event.clear()
        self._task = asyncio.create_task(self._worker(), name="flt-term-researcher")

    async def stop(self) -> None:
        """停止后台联网研究协程。"""
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None

    async def enqueue_entry(self, entry: TranscriptEntry) -> None:
        """将刚落盘的字幕条目放入后台研究队列。"""
        if self._queue.full():
            with contextlib.suppress(asyncio.QueueEmpty):
                self._queue.get_nowait()
        with contextlib.suppress(asyncio.QueueFull):
            self._queue.put_nowait(entry)

    async def _worker(self) -> None:
        """按批次大小与防抖时间窗口聚合字幕并执行后台分析。"""
        pending: list[TranscriptEntry] = []
        loop = asyncio.get_running_loop()
        last_flush = loop.time()

        while not self._stop_event.is_set():
            cfg = self.get_config()
            try:
                item = await asyncio.wait_for(self._queue.get(), timeout=1.0)
                pending.append(item)
            except asyncio.TimeoutError:
                pass

            if not pending:
                last_flush = loop.time()
                continue

            elapsed = loop.time() - last_flush
            if len(pending) >= cfg.research_batch_size or elapsed >= cfg.research_interval_sec:
                batch = list(pending)
                pending.clear()
                last_flush = loop.time()
                if (
                    cfg.topic_detection_enabled
                    or cfg.web_research_enabled
                    or cfg.sentence_optimize_enabled
                ):
                    await self.process_batch(batch)

    async def process_batch(self, batch: list[TranscriptEntry]) -> dict[str, Any] | None:
        """对一批已保存字幕执行主题识别与 Google Search 联网术语推断。

        参数:
            batch: 新近落盘的字幕条目列表。

        返回:
            解析后的结构化研究结果字典；未启用或调用失败时返回 None。
        """
        cfg = self.get_config()
        if not self._api_key:
            return None

        recent = self.transcript_store.get_recent_entries(limit=25)
        if not recent:
            recent = batch

        _, research_prompt = load_prompt_templates(self.translator_md_path)
        glossary_block = self.glossary_store.format_for_prompt(cfg.target_language, max_terms=100)
        transcript_lines = "\n".join(
            f"- [id={item.entry_id}] 原文: {item.source_text or '（未转写）'} | 译文: {item.translated_text}"
            for item in recent
        )

        user_input = (
            f"{research_prompt}\n\n"
            f"目标语言代码：{cfg.target_language}\n"
            f"已识别主题：{cfg.detected_topic or '暂无'}\n"
            f"现有术语表：\n{glossary_block}\n\n"
            f"近期已保存字幕：\n{transcript_lines}"
        )

        try:
            raw_output = await asyncio.to_thread(
                self._call_gemini_research,
                self._api_key,
                cfg.research_model,
                user_input,
                cfg.web_research_enabled,
            )
        except Exception as exc:
            logger.warning("后台术语研究调用失败: %s", exc)
            return None

        parsed = _extract_json_object(raw_output)
        if not parsed:
            return None

        if cfg.topic_detection_enabled:
            topic = str(parsed.get("detected_topic") or "").strip()
            if topic and topic != cfg.detected_topic:
                self.update_topic(topic)
                await self.on_event({"type": "topic.updated", "topic": topic})

        if cfg.web_research_enabled or cfg.sentence_optimize_enabled:
            if cfg.web_research_enabled:
                raw_terms = parsed.get("terms")
                if isinstance(raw_terms, list) and raw_terms:
                    valid_terms = [
                        {
                            **t,
                            "target_language": str(t.get("target_language") or cfg.target_language),
                        }
                        for t in raw_terms
                        if isinstance(t, dict)
                        and float(t.get("confidence", 0.0)) >= 0.6
                        and t.get("source_term")
                        and t.get("target_term")
                    ]
                    if valid_terms:
                        filename, changed = self.glossary_store.upsert_autogenerated_terms(
                            valid_terms
                        )
                        if changed > 0:
                            await self.on_event(
                                {
                                    "type": "glossary.updated",
                                    "filename": filename,
                                    "changed_count": changed,
                                    "glossaries": self.glossary_store.list_glossaries(),
                                }
                            )
                            if cfg.auto_sync_glossary and self.on_glossary_changed is not None:
                                self.on_glossary_changed()

            raw_merges = parsed.get("merges") if cfg.sentence_optimize_enabled else None
            if isinstance(raw_merges, list):
                for merge_item in raw_merges:
                    if not isinstance(merge_item, dict):
                        continue
                    raw_ids = merge_item.get("entry_ids")
                    merged_text = str(merge_item.get("merged_text") or "").strip()
                    if isinstance(raw_ids, list) and merged_text:
                        res = self.transcript_store.merge_entries(
                            [str(i) for i in raw_ids],
                            merged_text,
                        )
                        if res is not None:
                            await self.on_event(
                                {
                                    "type": "subtitle.merged",
                                    "kept_entry": res["kept_entry"],
                                    "removed_ids": res["removed_ids"],
                                }
                            )

            raw_corrections = parsed.get("corrections")
            if isinstance(raw_corrections, list):
                for corr in raw_corrections:
                    if not isinstance(corr, dict):
                        continue
                    entry_id = str(corr.get("entry_id") or "").strip()
                    corrected_text = str(corr.get("corrected_text") or "").strip()
                    if entry_id and corrected_text:
                        updated = self.transcript_store.apply_correction(entry_id, corrected_text)
                        if updated is not None:
                            await self.on_event(
                                {
                                    "type": "subtitle.corrected",
                                    "entry_id": entry_id,
                                    "corrected_text": updated.corrected_text or corrected_text,
                                }
                            )

        return parsed

    @staticmethod
    def _call_gemini_research(
        api_key: str,
        model_name: str,
        prompt_text: str,
        use_google_search: bool,
    ) -> str:
        """同步调用 Gemini 4 Hydrogen Interactions API（含 Google Search 联网检索）。"""
        from google import genai

        client = genai.Client(api_key=api_key)
        kwargs: dict[str, Any] = {
            "model": model_name,
            "input": prompt_text,
        }
        if use_google_search:
            kwargs["tools"] = [{"type": "google_search"}]

        interaction = client.interactions.create(**kwargs)
        return str(getattr(interaction, "output_text", "") or "")
