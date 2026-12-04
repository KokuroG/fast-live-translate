import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen } from "electron";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const BACKEND_HOST = process.env.FLT_BACKEND_HOST || "127.0.0.1";
const BACKEND_PORT = Number(process.env.FLT_BACKEND_PORT || "18765");
const BACKEND_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}`;
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;
let overlayClickThrough = false;
let overlayVisible = true;

/**
 * 探测本地 Python 后端服务是否已就绪。
 */
function checkBackendReady(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`${BACKEND_URL}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(800, () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * 若本地后端尚未运行，则拉起 Python 3.13 听译后端子进程并等待就绪。
 */
async function ensureBackendRunning(): Promise<void> {
  if (await checkBackendReady()) {
    return;
  }

  const isPackaged = app.isPackaged;
  const resourcesRoot = isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, "..", "..");
  const runtimeRoot = isPackaged
    ? path.dirname(process.execPath)
    : path.resolve(__dirname, "..", "..");

  const pythonCandidates = [
    path.join(resourcesRoot, "backend", ".venv", "Scripts", "python.exe"),
    path.join(runtimeRoot, "backend", ".venv", "Scripts", "python.exe"),
    "python",
  ];
  const pythonCmd = pythonCandidates.find((p) => p === "python" || fs.existsSync(p)) || "python";

  const backendSrc = path.join(resourcesRoot, "backend", "src");
  const existingPyPath = process.env.PYTHONPATH || "";
  const pythonPath = fs.existsSync(backendSrc)
    ? existingPyPath
      ? `${backendSrc}${path.delimiter}${existingPyPath}`
      : backendSrc
    : existingPyPath;

  backendProcess = spawn(pythonCmd, ["-m", "flt_backend.main"], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      FLT_PROJECT_ROOT: runtimeRoot,
      FLT_RESOURCES_ROOT: resourcesRoot,
      FLT_BACKEND_HOST: BACKEND_HOST,
      FLT_BACKEND_PORT: String(BACKEND_PORT),
      PYTHONPATH: pythonPath,
    },
    stdio: "ignore",
    windowsHide: true,
  });

  for (let i = 0; i < 40; i += 1) {
    if (await checkBackendReady()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * 加载主界面或透明悬浮窗页面 URL。
 */
function loadRoute(win: BrowserWindow, hashRoute: string): void {
  const useDist = app.isPackaged || process.env.FLT_USE_DIST === "1";
  const htmlPath = path.join(__dirname, "..", "dist", "index.html");
  if (!useDist) {
    win.webContents.once("did-fail-load", () => {
      if (!win.isDestroyed() && fs.existsSync(htmlPath)) {
        void win.loadFile(htmlPath, { hash: hashRoute.replace(/^#/, "") });
      }
    });
    void win.loadURL(`${DEV_SERVER_URL}${hashRoute}`);
  } else {
    void win.loadFile(htmlPath, { hash: hashRoute.replace(/^#/, "") });
  }
}

/**
 * 创建主控制工作区窗口。
 */
function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 700,
    minWidth: 390,
    minHeight: 560,
    backgroundColor: "#eef2f4",
    title: "Fast-live-Translate",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  loadRoute(mainWindow, "");

  mainWindow.on("closed", () => {
    mainWindow = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.close();
    }
  });
}

/**
 * 创建透明置顶实时字幕悬浮窗口。
 */
function createOverlayWindow(): void {
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const width = 780;
  const height = 240;
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(workArea.y + workArea.height - height - 36);

  overlayWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: 360,
    minHeight: 150,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, "screen-saver");
  loadRoute(overlayWindow, "#/overlay");

  overlayWindow.on("closed", () => {
    overlayWindow = null;
  });
}

/**
 * 切换悬浮字幕窗口点击穿透状态并同步通知渲染层。
 */
function applyOverlayClickThrough(enabled: boolean): void {
  overlayClickThrough = enabled;
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }
  overlayWindow.setIgnoreMouseEvents(enabled, { forward: true });
  overlayWindow.webContents.send("overlay:click-through-changed", enabled);
}

/**
 * 切换悬浮字幕窗口显示与隐藏状态。
 */
function applyOverlayVisible(visible: boolean): void {
  overlayVisible = visible;
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }
  if (visible) {
    overlayWindow.showInactive();
  } else {
    overlayWindow.hide();
  }
  mainWindow?.webContents.send("overlay:visible-changed", visible);
}

/**
 * 注册所有 Electron IPC 通信处理器。
 */
function registerIpcHandlers(): void {
  ipcMain.handle("app:get-backend-url", () => BACKEND_URL);

  ipcMain.handle("overlay:set-visible", (_evt, visible: boolean) => {
    applyOverlayVisible(Boolean(visible));
    return overlayVisible;
  });

  ipcMain.handle("overlay:set-click-through", (_evt, enabled: boolean) => {
    applyOverlayClickThrough(Boolean(enabled));
    return overlayClickThrough;
  });

  ipcMain.handle("overlay:get-bounds", () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      return null;
    }
    return overlayWindow.getBounds();
  });

  ipcMain.handle(
    "overlay:set-bounds",
    (_evt, bounds: { x?: number; y?: number; width?: number; height?: number }) => {
      if (!overlayWindow || overlayWindow.isDestroyed()) {
        return;
      }
      const current = overlayWindow.getBounds();
      const nextWidth =
        typeof bounds.width === "number" ? Math.max(360, Math.round(bounds.width)) : current.width;
      const nextHeight =
        typeof bounds.height === "number"
          ? Math.max(150, Math.round(bounds.height))
          : current.height;
      overlayWindow.setBounds({
        x: typeof bounds.x === "number" ? Math.round(bounds.x) : current.x,
        y: typeof bounds.y === "number" ? Math.round(bounds.y) : current.y,
        width: nextWidth,
        height: nextHeight,
      });
    },
  );

  ipcMain.handle("dialog:open-glossary-file", async () => {
    if (!mainWindow) {
      return null;
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择术语库文件",
      properties: ["openFile"],
      filters: [
        { name: "术语库文件", extensions: ["json", "csv", "tsv", "txt"] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const filePath = result.filePaths[0];
    const content = fs.readFileSync(filePath, "utf-8");
    return {
      filename: path.basename(filePath),
      content,
    };
  });
}

app.whenReady().then(async () => {
  await ensureBackendRunning();
  registerIpcHandlers();
  createMainWindow();
  createOverlayWindow();

  globalShortcut.register("Alt+Shift+T", () => {
    applyOverlayClickThrough(!overlayClickThrough);
  });
  globalShortcut.register("Alt+Shift+S", () => {
    applyOverlayVisible(!overlayVisible);
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
    backendProcess = null;
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
