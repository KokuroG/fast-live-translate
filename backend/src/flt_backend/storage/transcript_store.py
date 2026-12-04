"""实时字幕多格式（JSONL、TXT、SRT）落盘与检索模块。"""

from __future__ import annotations

import json
import threading
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _format_srt_timestamp(seconds: float) -> str:
    """将秒数格式化为标准 SRT 时间戳（HH:MM:SS,mmm）。"""
    total_ms = max(0, int(round(seconds * 1000)))
    hours, rem = divmod(total_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, millis = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


@dataclass(slots=True)
class TranscriptEntry:
    """单句定稿翻译字幕的数据结构。"""

    entry_id: str
    index: int
    timestamp: str
    elapsed_start_sec: float
    elapsed_end_sec: float
    source_text: str
    translated_text: str
    target_language: str
    topic: str = ""
    corrected_text: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """转换为可序列化的字典对象。"""
        return asdict(self)


class TranscriptStore:
    """负责实时追加写入并持久化字幕记录文件的存储管理器。"""

    def __init__(self, transcripts_dir: Path) -> None:
        """初始化字幕存储管理器。

        参数:
            transcripts_dir: 存放字幕文件（jsonl/txt/srt）的根目录。
        """
        self.transcripts_dir = transcripts_dir
        self.transcripts_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._session_started_at: datetime | None = None
        self._session_stem: str = ""
        self._entries: list[TranscriptEntry] = []

    def start_session(self, target_language: str) -> str:
        """开启新的听译会话并生成对应的会话文件前缀。

        参数:
            target_language: 目标语言代码。

        返回:
            本次会话的文件前缀名称。
        """
        with self._lock:
            now = datetime.now()
            self._session_started_at = now
            self._session_stem = f"{now.strftime('%Y-%m-%d_%H-%M-%S')}_{target_language}"
            self._entries.clear()
            return self._session_stem

    @property
    def current_session_stem(self) -> str:
        """返回当前活跃会话的文件前缀。"""
        return self._session_stem

    def append_sentence(
        self,
        source_text: str,
        translated_text: str,
        target_language: str,
        topic: str = "",
        elapsed_start_sec: float | None = None,
        elapsed_end_sec: float | None = None,
    ) -> TranscriptEntry:
        """将一句定稿翻译立即追加写入并刷新至 JSONL、TXT 与 SRT 文件。

        参数:
            source_text: 源语言转写文本。
            translated_text: 目标语言译文。
            target_language: 目标语言代码。
            topic: 当前识别主题。
            elapsed_start_sec: 句段起始相对秒数。
            elapsed_end_sec: 句段结束相对秒数。

        返回:
            已落盘的 TranscriptEntry 实例。
        """
        with self._lock:
            if not self._session_stem:
                now = datetime.now()
                self._session_started_at = now
                self._session_stem = f"{now.strftime('%Y-%m-%d_%H-%M-%S')}_{target_language}"

            now_utc = datetime.now(timezone.utc)
            assert self._session_started_at is not None
            elapsed_now = max(
                0.2,
                (datetime.now() - self._session_started_at).total_seconds(),
            )
            start_sec = (
                elapsed_start_sec
                if elapsed_start_sec is not None
                else max(0.0, elapsed_now - 2.0)
            )
            end_sec = elapsed_end_sec if elapsed_end_sec is not None else max(start_sec + 0.5, elapsed_now)

            index = len(self._entries) + 1
            entry = TranscriptEntry(
                entry_id=uuid.uuid4().hex[:12],
                index=index,
                timestamp=now_utc.isoformat(),
                elapsed_start_sec=round(start_sec, 3),
                elapsed_end_sec=round(end_sec, 3),
                source_text=source_text.strip(),
                translated_text=translated_text.strip(),
                target_language=target_language,
                topic=topic.strip(),
            )
            self._entries.append(entry)

            jsonl_path = self.transcripts_dir / f"{self._session_stem}.jsonl"
            txt_path = self.transcripts_dir / f"{self._session_stem}.txt"
            srt_path = self.transcripts_dir / f"{self._session_stem}.srt"

            with jsonl_path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry.to_dict(), ensure_ascii=False) + "\n")
                f.flush()

            with txt_path.open("a", encoding="utf-8") as f:
                time_label = datetime.now().strftime("%H:%M:%S")
                if entry.source_text:
                    f.write(f"[{time_label}] {entry.translated_text} ({entry.source_text})\n")
                else:
                    f.write(f"[{time_label}] {entry.translated_text}\n")
                f.flush()

            with srt_path.open("a", encoding="utf-8") as f:
                f.write(
                    f"{entry.index}\n"
                    f"{_format_srt_timestamp(entry.elapsed_start_sec)} --> "
                    f"{_format_srt_timestamp(entry.elapsed_end_sec)}\n"
                    f"{entry.translated_text}\n\n"
                )
                f.flush()

            return entry

    def apply_correction(self, entry_id: str, corrected_text: str) -> TranscriptEntry | None:
        """为已保存的字幕条目补充后台修正译文并重写当日 JSONL 记录。

        参数:
            entry_id: 目标字幕条目唯一标识。
            corrected_text: 修正后的目标语译文。

        返回:
            更新后的 TranscriptEntry；若未找到条目则返回 None。
        """
        with self._lock:
            target_entry: TranscriptEntry | None = None
            for item in self._entries:
                if item.entry_id == entry_id:
                    item.corrected_text = corrected_text.strip()
                    target_entry = item
                    break
            if target_entry is None or not self._session_stem:
                return None

            jsonl_path = self.transcripts_dir / f"{self._session_stem}.jsonl"
            tmp_path = jsonl_path.with_suffix(".tmp")
            with tmp_path.open("w", encoding="utf-8") as f:
                for item in self._entries:
                    f.write(json.dumps(item.to_dict(), ensure_ascii=False) + "\n")
            tmp_path.replace(jsonl_path)
            return target_entry

    def get_recent_entries(self, limit: int = 25) -> list[TranscriptEntry]:
        """获取当前会话最近若干条字幕记录，用于后台主题与术语上下文推断。

        参数:
            limit: 返回的最大条目数。

        返回:
            按时间顺序排列的最近 TranscriptEntry 列表。
        """
        with self._lock:
            return list(self._entries[-limit:])

    def clear_current_entries(self) -> None:
        """清空内存中当前实时译文列表并重置活跃会话前缀（保留磁盘历史文件）。"""
        with self._lock:
            self._entries.clear()
            self._session_stem = ""
            self._session_start = None if hasattr(self, "_session_start") else None

    def flush_current_session(self) -> dict[str, Any]:
        """同步将当前会话全部记录刷新落盘并返回当前会话信息。

        返回:
            包含当前会话前缀及文件路径的字典；若无活跃会话则返回空字典。
        """
        with self._lock:
            if not self._session_stem or not self._entries:
                return {}

            jsonl_path = self.transcripts_dir / f"{self._session_stem}.jsonl"
            txt_path = self.transcripts_dir / f"{self._session_stem}.txt"
            srt_path = self.transcripts_dir / f"{self._session_stem}.srt"

            tmp_jsonl = jsonl_path.with_suffix(".jsonl.tmp")
            with tmp_jsonl.open("w", encoding="utf-8") as f:
                for entry in self._entries:
                    f.write(json.dumps(entry.to_dict(), ensure_ascii=False) + "\n")
            tmp_jsonl.replace(jsonl_path)

            tmp_txt = txt_path.with_suffix(".txt.tmp")
            with tmp_txt.open("w", encoding="utf-8") as f:
                for entry in self._entries:
                    display_text = entry.corrected_text or entry.translated_text
                    if entry.source_text:
                        f.write(f"[{entry.timestamp}] {display_text} ({entry.source_text})\n")
                    else:
                        f.write(f"[{entry.timestamp}] {display_text}\n")
            tmp_txt.replace(txt_path)

            tmp_srt = srt_path.with_suffix(".srt.tmp")
            with tmp_srt.open("w", encoding="utf-8") as f:
                for entry in self._entries:
                    display_text = entry.corrected_text or entry.translated_text
                    f.write(
                        f"{entry.index}\n"
                        f"{_format_srt_timestamp(entry.elapsed_start_sec)} --> "
                        f"{_format_srt_timestamp(entry.elapsed_end_sec)}\n"
                        f"{display_text}\n\n"
                    )
            tmp_srt.replace(srt_path)

            return {
                "stem": self._session_stem,
                "count": len(self._entries),
                "jsonl": str(jsonl_path),
                "txt": str(txt_path),
                "srt": str(srt_path),
            }

    def resolve_history_file(self, stem: str, prefer_txt: bool = True) -> Path | None:
        """安全解析历史字幕文件路径，防止路径穿越。

        参数:
            stem: 会话文件前缀名（不含路径分隔符与扩展名）。
            prefer_txt: 是否优先返回可读性更好的 TXT 文件。

        返回:
            存在且合法的文件 Path 对象；无效或不存在时返回 None。
        """
        cleaned = stem.strip()
        if not cleaned or Path(cleaned).name != cleaned or "/" in cleaned or "\\" in cleaned:
            return None

        root_resolved = self.transcripts_dir.resolve()
        exts = [".txt", ".srt", ".jsonl"] if prefer_txt else [".jsonl", ".txt", ".srt"]
        for ext in exts:
            candidate = (self.transcripts_dir / f"{cleaned}{ext}").resolve()
            if candidate.parent != root_resolved:
                continue
            if candidate.exists() and candidate.is_file():
                return candidate
        return None

    def delete_history(self, stem: str) -> bool:
        """删除指定会话前缀对应的全部字幕历史文件（jsonl/txt/srt）。

        参数:
            stem: 会话文件前缀名。

        返回:
            若至少删除了一个文件返回 True，否则返回 False。
        """
        cleaned = stem.strip()
        if not cleaned or Path(cleaned).name != cleaned or "/" in cleaned or "\\" in cleaned:
            return False

        root_resolved = self.transcripts_dir.resolve()
        deleted_any = False
        with self._lock:
            for ext in (".jsonl", ".txt", ".srt"):
                candidate = (self.transcripts_dir / f"{cleaned}{ext}").resolve()
                if candidate.parent == root_resolved and candidate.exists() and candidate.is_file():
                    candidate.unlink()
                    deleted_any = True
            if deleted_any and self._session_stem == cleaned:
                self._entries.clear()
                self._session_stem = ""
        return deleted_any

    def list_transcript_files(self) -> list[dict[str, Any]]:
        """按会话前缀聚合列出字幕存储目录中的历史字幕文件元信息。"""
        grouped: dict[str, dict[str, Any]] = {}
        for path in self.transcripts_dir.iterdir():
            if not path.is_file() or path.suffix.lower() not in {".jsonl", ".txt", ".srt"}:
                continue
            stem = path.stem
            stat = path.stat()
            ext = path.suffix.lower().lstrip(".")
            item = grouped.get(stem)
            if item is None:
                grouped[stem] = {
                    "stem": stem,
                    "name": path.name,
                    "path": str(path),
                    "jsonl_path": str(path) if ext == "jsonl" else "",
                    "formats": [ext],
                    "size_bytes": stat.st_size,
                    "modified_at": datetime.fromtimestamp(stat.st_mtime).isoformat(),
                    "_mtime": stat.st_mtime,
                }
            else:
                if ext not in item["formats"]:
                    item["formats"].append(ext)
                item["size_bytes"] += stat.st_size
                if stat.st_mtime > item["_mtime"]:
                    item["_mtime"] = stat.st_mtime
                    item["modified_at"] = datetime.fromtimestamp(stat.st_mtime).isoformat()
                if ext == "txt":
                    item["name"] = path.name
                    item["path"] = str(path)
                elif ext == "jsonl":
                    item["jsonl_path"] = str(path)

        result = sorted(grouped.values(), key=lambda x: x["_mtime"], reverse=True)
        for row in result:
            row.pop("_mtime", None)
        return result
