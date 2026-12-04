"""实时音频捕获、16kHz 单声道重采样与 100ms 帧分发模块。"""

from __future__ import annotations

import asyncio
import logging
import math
import subprocess
import sys
import threading
from array import array
from pathlib import Path
from typing import Callable

logger = logging.getLogger(__name__)

TARGET_SAMPLE_RATE = 16000
TARGET_CHANNELS = 1
CHUNK_DURATION_MS = 100
CHUNK_SAMPLES = int(TARGET_SAMPLE_RATE * CHUNK_DURATION_MS / 1000)
CHUNK_BYTES = CHUNK_SAMPLES * 2  # 16-bit PCM = 2 bytes per sample -> 3200 bytes


def resample_pcm16_to_16k_mono(
    raw_bytes: bytes,
    src_rate: int,
    src_channels: int,
) -> bytes:
    """将任意采样率与声道数的 16-bit 小端 PCM 音频重采样为 16kHz 单声道。

    参数:
        raw_bytes: 原始 16-bit 小端有符号 PCM 字节流。
        src_rate: 输入音频采样率（Hz）。
        src_channels: 输入音频声道数。

    返回:
        符合 Gemini Live API 要求的 16kHz、16-bit、单声道小端 PCM 字节流。
    """
    if not raw_bytes:
        return b""
    usable_bytes = (len(raw_bytes) // 2) * 2
    if usable_bytes == 0:
        return b""

    raw_samples = array("h")
    raw_samples.frombytes(raw_bytes[:usable_bytes])
    if sys.byteorder != "little":
        raw_samples.byteswap()

    channels = max(1, int(src_channels))
    if channels > 1:
        frame_count = len(raw_samples) // channels
        if frame_count == 0:
            return b""
        mono: list[float] = [
            sum(raw_samples[i * channels : (i + 1) * channels]) / channels
            for i in range(frame_count)
        ]
    else:
        mono = [float(s) for s in raw_samples]

    if src_rate != TARGET_SAMPLE_RATE and len(mono) > 1 and src_rate > 0:
        target_len = max(1, int(round(len(mono) * TARGET_SAMPLE_RATE / src_rate)))
        if target_len == 1:
            resampled = [mono[0]]
        else:
            step = (len(mono) - 1) / (target_len - 1)
            last_idx = len(mono) - 1
            resampled = []
            for i in range(target_len):
                pos = i * step
                lo = int(pos)
                hi = lo + 1 if lo < last_idx else last_idx
                frac = pos - lo
                resampled.append(mono[lo] + (mono[hi] - mono[lo]) * frac)
    else:
        resampled = mono

    out = array("h", (max(-32768, min(32767, int(round(v)))) for v in resampled))
    if sys.byteorder != "little":
        out.byteswap()
    return out.tobytes()


def compute_rms_level(pcm16_bytes: bytes) -> float:
    """计算 16-bit PCM 音频块的归一化均方根音量能量（0.0 到 1.0）。

    参数:
        pcm16_bytes: 16-bit 小端 PCM 字节流。

    返回:
        归一化后的能量值，用于前端波形与状态指示。
    """
    if not pcm16_bytes:
        return 0.0
    usable_bytes = (len(pcm16_bytes) // 2) * 2
    if usable_bytes == 0:
        return 0.0
    samples = array("h")
    samples.frombytes(pcm16_bytes[:usable_bytes])
    if sys.byteorder != "little":
        samples.byteswap()
    if len(samples) == 0:
        return 0.0
    mean_square = sum((s / 32768.0) ** 2 for s in samples) / len(samples)
    rms = math.sqrt(mean_square)
    return min(1.0, max(0.0, rms * 3.5))


class AudioCaptureManager:
    """管理实时音频捕获线程，支持进程级采集器与 WASAPI 设备环回回退。"""

    def __init__(
        self,
        native_exe_path: Path | None = None,
        on_level: Callable[[float], None] | None = None,
    ) -> None:
        """初始化音频采集管理器。

        参数:
            native_exe_path: 可选 Windows 进程级环回采集可执行文件路径。
            on_level: 可选音量能量回调函数。
        """
        self.native_exe_path = native_exe_path
        self.on_level = on_level
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._process: subprocess.Popen[bytes] | None = None
        self._active_mode: str = "idle"

    @property
    def active_mode(self) -> str:
        """返回当前实际运行的音频采集后端模式名称。"""
        return self._active_mode

    def start(
        self,
        loop: asyncio.AbstractEventLoop,
        output_queue: asyncio.Queue[bytes],
        target_pid: int | None = None,
        audio_mode: str = "process_loopback",
    ) -> None:
        """启动后台音频采集线程并将 100ms PCM 帧推入异步队列。

        参数:
            loop: 主事件循环，用于跨线程安全投递队列数据。
            output_queue: 接收 16kHz 单声道 3200 字节 PCM 块的异步队列。
            target_pid: 目标窗口对应的进程 PID。
            audio_mode: 首选采集模式（process_loopback 或 system_loopback）。
        """
        self.stop()
        self._stop_event.clear()

        use_native = (
            audio_mode == "process_loopback"
            and target_pid
            and target_pid > 0
            and self.native_exe_path is not None
            and self.native_exe_path.exists()
        )

        if use_native:
            self._active_mode = "process_loopback"
            self._thread = threading.Thread(
                target=self._run_native_capture,
                args=(loop, output_queue, int(target_pid)),
                daemon=True,
                name="flt-process-audio",
            )
        else:
            self._active_mode = "system_loopback"
            self._thread = threading.Thread(
                target=self._run_wasapi_loopback,
                args=(loop, output_queue),
                daemon=True,
                name="flt-wasapi-loopback",
            )
        self._thread.start()

    def stop(self) -> None:
        """停止当前音频采集线程并释放子进程与音频设备资源。"""
        self._stop_event.set()
        if self._process is not None:
            try:
                self._process.terminate()
                self._process.wait(timeout=2)
            except Exception:
                try:
                    self._process.kill()
                except Exception:
                    pass
            self._process = None
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2)
        self._thread = None
        self._active_mode = "idle"

    def _enqueue_pcm_chunk(
        self,
        loop: asyncio.AbstractEventLoop,
        output_queue: asyncio.Queue[bytes],
        chunk: bytes,
    ) -> None:
        """在队列满时丢弃最旧音频帧，保证实时听译低延迟。"""
        if self.on_level is not None:
            self.on_level(compute_rms_level(chunk))

        def _put() -> None:
            if output_queue.full():
                try:
                    output_queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                output_queue.put_nowait(chunk)
            except asyncio.QueueFull:
                pass

        if not loop.is_closed():
            loop.call_soon_threadsafe(_put)

    def _run_native_capture(
        self,
        loop: asyncio.AbstractEventLoop,
        output_queue: asyncio.Queue[bytes],
        pid: int,
    ) -> None:
        """运行原生进程级环回采集子进程；失败时自动降级到设备环回。"""
        assert self.native_exe_path is not None
        try:
            creation_flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            self._process = subprocess.Popen(
                [str(self.native_exe_path), "--pid", str(pid)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=creation_flags,
            )
            assert self._process.stdout is not None
            buffer = bytearray()
            while not self._stop_event.is_set():
                data = self._process.stdout.read(CHUNK_BYTES)
                if not data:
                    break
                buffer.extend(data)
                while len(buffer) >= CHUNK_BYTES:
                    frame = bytes(buffer[:CHUNK_BYTES])
                    del buffer[:CHUNK_BYTES]
                    self._enqueue_pcm_chunk(loop, output_queue, frame)
        except Exception as exc:
            logger.warning("进程级环回采集异常，降级为系统环回: %s", exc)
        finally:
            if self._process is not None:
                try:
                    self._process.terminate()
                except Exception:
                    pass
                self._process = None

        if not self._stop_event.is_set():
            self._active_mode = "system_loopback"
            self._run_wasapi_loopback(loop, output_queue)

    def _run_wasapi_loopback(
        self,
        loop: asyncio.AbstractEventLoop,
        output_queue: asyncio.Queue[bytes],
    ) -> None:
        """使用 pyaudiowpatch 采集 Windows WASAPI 默认播放设备环回音频。"""
        try:
            import pyaudiowpatch as pyaudio
        except ImportError as exc:
            logger.error("未安装 pyaudiowpatch，无法开启系统音频环回: %s", exc)
            return

        pa = pyaudio.PyAudio()
        stream = None
        try:
            wasapi_info = pa.get_host_api_info_by_type(pyaudio.paWASAPI)
            default_speakers = pa.get_device_info_by_index(wasapi_info["defaultOutputDevice"])
            if not default_speakers.get("isLoopbackDevice", False):
                for loopback in pa.get_loopback_device_info_generator():
                    if default_speakers["name"] in loopback["name"]:
                        default_speakers = loopback
                        break

            src_rate = int(default_speakers["defaultSampleRate"])
            src_channels = max(1, int(default_speakers["maxInputChannels"]))
            frames_per_buffer = max(256, int(src_rate * CHUNK_DURATION_MS / 1000))

            stream = pa.open(
                format=pyaudio.paInt16,
                channels=src_channels,
                rate=src_rate,
                frames_per_buffer=frames_per_buffer,
                input=True,
                input_device_index=int(default_speakers["index"]),
            )

            pcm_buffer = bytearray()
            while not self._stop_event.is_set():
                raw = stream.read(frames_per_buffer, exception_on_overflow=False)
                converted = resample_pcm16_to_16k_mono(raw, src_rate, src_channels)
                pcm_buffer.extend(converted)
                while len(pcm_buffer) >= CHUNK_BYTES:
                    frame = bytes(pcm_buffer[:CHUNK_BYTES])
                    del pcm_buffer[:CHUNK_BYTES]
                    self._enqueue_pcm_chunk(loop, output_queue, frame)
        except Exception as exc:
            logger.exception("WASAPI 系统环回采集失败: %s", exc)
        finally:
            if stream is not None:
                try:
                    stream.stop_stream()
                    stream.close()
                except Exception:
                    pass
            try:
                pa.terminate()
            except Exception:
                pass
