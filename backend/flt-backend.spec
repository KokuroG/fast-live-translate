# -*- mode: python ; coding: utf-8 -*-
"""Fast-live-Translate Python 后端 PyInstaller 单文件打包配置文件。"""

from PyInstaller.utils.hooks import collect_all, collect_submodules

datas = []
binaries = []
hiddenimports = [
    "win32api",
    "win32con",
    "win32gui",
    "win32process",
    "comtypes",
    "comtypes.stream",
    "psutil",
    "dotenv",
    "truststore",
    "httpx",
    "httpcore",
    "httpx2",
    "httpcore2",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
]

for pkg in ("pyaudiowpatch", "certifi"):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(pkg)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

hiddenimports += collect_submodules("google.genai", filter=lambda name: ".tests" not in name)
for pkg in ("uvicorn", "websockets", "flt_backend"):
    hiddenimports += collect_submodules(pkg)

a = Analysis(
    ["pyinstaller_entry.py"],
    pathex=["src"],
    binaries=binaries,
    datas=datas,
    hiddenimports=list(dict.fromkeys(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "numpy",
        "pytest",
        "pygments",
        "watchfiles",
        "unittest",
        "tkinter",
        "setuptools",
        "pip",
        "wheel",
    ],
    noarchive=False,
    optimize=1,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="flt-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
)
