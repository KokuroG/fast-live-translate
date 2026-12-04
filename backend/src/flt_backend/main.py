"""Fast-live-Translate 后端服务启动入口。"""

from __future__ import annotations

import logging
import os

import uvicorn

from flt_backend.server.app import create_app


def main() -> None:
    """配置日志并启动 FastAPI/Uvicorn 本地监听服务，支持优雅退出。"""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    host = os.getenv("FLT_BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("FLT_BACKEND_PORT", "18765"))
    app = create_app()
    config = uvicorn.Config(app, host=host, port=port, log_level="info")
    server = uvicorn.Server(config)
    app.state.uvicorn_server = server
    server.run()


if __name__ == "__main__":
    main()
