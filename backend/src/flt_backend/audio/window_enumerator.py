"""Windows 桌面可见窗口枚举与进程信息解析模块。"""

from __future__ import annotations

import sys
from dataclasses import asdict, dataclass
from typing import Any

import psutil


@dataclass(slots=True)
class WindowInfo:
    """桌面可选音频来源窗口的数据结构。"""

    hwnd: int
    pid: int
    title: str
    process_name: str
    is_system_default: bool = False

    def to_dict(self) -> dict[str, Any]:
        """转换为可 JSON 序列化的字典格式。"""
        return asdict(self)


def list_audio_target_windows() -> list[WindowInfo]:
    """枚举当前桌面所有可见应用窗口并在首位附加系统默认环回入口。

    返回:
        包含系统默认环回项与各可见窗口信息的 WindowInfo 列表。
    """
    windows: list[WindowInfo] = [
        WindowInfo(
            hwnd=0,
            pid=0,
            title="系统默认音频输出（全局环回）",
            process_name="system-loopback",
            is_system_default=True,
        )
    ]

    if sys.platform != "win32":
        return windows

    try:
        import win32gui
        import win32process
    except ImportError:
        return windows

    seen_keys: set[tuple[int, str]] = set()

    def _enum_callback(hwnd: int, _extra: Any) -> bool:
        """Win32 枚举窗口回调函数，过滤不可见或无标题窗口。"""
        if not win32gui.IsWindowVisible(hwnd):
            return True
        title = (win32gui.GetWindowText(hwnd) or "").strip()
        if not title:
            return True
        # 跳过自身悬浮字幕窗口与系统壳层窗口
        if title in {"Program Manager", "Windows Input Experience"}:
            return True
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            proc = psutil.Process(pid)
            process_name = proc.name()
        except Exception:
            pid = 0
            process_name = "unknown"

        dedup_key = (pid, title)
        if dedup_key in seen_keys:
            return True
        seen_keys.add(dedup_key)
        windows.append(
            WindowInfo(
                hwnd=int(hwnd),
                pid=int(pid),
                title=title,
                process_name=process_name,
                is_system_default=False,
            )
        )
        return True

    try:
        win32gui.EnumWindows(_enum_callback, None)
    except Exception:
        pass

    return windows
