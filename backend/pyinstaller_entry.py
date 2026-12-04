"""PyInstaller 独立可执行文件打包入口脚本。"""

from __future__ import annotations

import os
import sys

from flt_backend.main import main


def _ensure_std_streams() -> None:
    """在无控制台窗口模式下补全标准输出与错误流，避免日志组件调用 isatty 异常。"""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


if __name__ == "__main__":
    _ensure_std_streams()
    main()
