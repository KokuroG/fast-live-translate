import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
} from "electron";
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
let tray: Tray | null = null;
let overlayClickThrough = false;
let overlayVisible = true;
let sessionRunning = false;
let isQuitting = false;
let activeRuntimeRoot = path.resolve(__dirname, "..", "..");

/**
 * 解析打包态下的可写运行数据根目录：
 * 1. 便携版优先使用可执行文件所在目录（PORTABLE_EXECUTABLE_DIR）；
 * 2. 安装版优先检测程序安装目录是否可写，可写时直接使用程序目录；
 * 3. 安装在受保护只读目录时回退至“文档/Fast-live-Translate”。
 */
function resolvePackagedRuntimeRoot(): string {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR?.trim();
  const candidates = [
    ...(portableDir ? [portableDir] : []),
    path.dirname(app.getPath("exe")),
    path.join(app.getPath("documents"), "Fast-live-Translate"),
  ];

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.flt-write-probe-${process.pid}`);
      fs.writeFileSync(probe, "");
      fs.unlinkSync(probe);
      return dir;
    } catch {
      // 目录不可写时继续尝试下一个候选目录
    }
  }
  return path.join(app.getPath("documents"), "Fast-live-Translate");
}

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
 * 若本地后端尚未运行，则拉起 Python 3.13 听译后端子进程或打包后的独立后端并等待就绪。
 */
async function ensureBackendRunning(): Promise<void> {
  if (await checkBackendReady()) {
    return;
  }

  let command = "";
  let args: string[] = [];
  let runtimeRoot = "";

  if (app.isPackaged) {
    runtimeRoot = resolvePackagedRuntimeRoot();
    fs.mkdirSync(runtimeRoot, { recursive: true });
    for (const sub of ["transcripts", "glossaries", "state"]) {
      fs.mkdirSync(path.join(runtimeRoot, "data", sub), { recursive: true });
    }

    const bundledTranslator = path.join(process.resourcesPath, "TRANSLATOR.md");
    const userTranslator = path.join(runtimeRoot, "TRANSLATOR.md");
    if (!fs.existsSync(userTranslator) && fs.existsSync(bundledTranslator)) {
      fs.copyFileSync(bundledTranslator, userTranslator);
    }

    const bundledExampleGlossary = path.join(process.resourcesPath, "example-glossary.txt");
    const userExampleGlossary = path.join(runtimeRoot, "data", "glossaries", "example-glossary.txt");
    if (!fs.existsSync(userExampleGlossary) && fs.existsSync(bundledExampleGlossary)) {
      fs.copyFileSync(bundledExampleGlossary, userExampleGlossary);
    }

    command = path.join(process.resourcesPath, "backend", "flt-backend.exe");
    args = [];
  } else {
    runtimeRoot = path.resolve(__dirname, "..", "..");
    const venvPython = path.join(runtimeRoot, "backend", ".venv", "Scripts", "python.exe");
    command = fs.existsSync(venvPython) ? venvPython : "python";
    args = ["-m", "flt_backend.main"];
  }
  activeRuntimeRoot = runtimeRoot;

  let exitedEarly = false;
  backendProcess = spawn(command, args, {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      FLT_PROJECT_ROOT: runtimeRoot,
      FLT_BACKEND_HOST: BACKEND_HOST,
      FLT_BACKEND_PORT: String(BACKEND_PORT),
    },
    stdio: "ignore",
    windowsHide: true,
  });

  backendProcess.once("exit", () => {
    exitedEarly = true;
  });

  for (let i = 0; i < 60; i += 1) {
    if (await checkBackendReady()) {
      return;
    }
    if (exitedEarly) {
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
 * 向本地 Python 后端发送简单 HTTP POST 请求并返回是否成功。
 */
function postBackendAction(apiPath: string, timeoutMs = 2500): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      `${BACKEND_URL}${apiPath}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) < 400);
      },
    );
    req.on("error", () => resolve(false));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(false);
    });
    req.write("{}");
    req.end();
  });
}

/**
 * 同步更新托盘右键菜单内容（根据当前听译运行状态切换操作文案）。
 */
function refreshTrayMenu(): void {
  if (!tray) {
    return;
  }
  const menu = Menu.buildFromTemplate([
    {
      label: "打开悬浮窗",
      click: () => {
        if (!overlayWindow || overlayWindow.isDestroyed()) {
          createOverlayWindow();
        }
        applyOverlayVisible(true);
        overlayWindow?.focus();
      },
    },
    {
      label: "打开主界面",
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          createMainWindow();
        }
        if (mainWindow?.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: sessionRunning ? "停止听译" : "开始听译",
      click: () => {
        void toggleSessionFromTray();
      },
    },
    {
      label: "打开数据目录",
      click: () => {
        void shell.openPath(activeRuntimeRoot);
      },
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        void gracefulShutdownAndQuit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

/**
 * 通过托盘菜单切换后端听译会话启动或停止状态。
 */
async function toggleSessionFromTray(): Promise<void> {
  const targetPath = sessionRunning ? "/api/session/stop" : "/api/session/start";
  const ok = await postBackendAction(targetPath, 4000);
  if (ok) {
    sessionRunning = !sessionRunning;
    refreshTrayMenu();
  }
}

/**
 * 创建系统托盘图标并绑定单击恢复与右键菜单。
 */
function createTray(): void {
  if (tray) {
    return;
  }
  const candidates = [
    path.join(__dirname, "..", "electron", "assets", "tray-icon.png"),
    path.join(process.resourcesPath || "", "electron", "assets", "tray-icon.png"),
  ];
  const iconPath = candidates.find((p) => p && fs.existsSync(p));
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip("Fast-live-Translate");
  tray.on("click", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    }
    if (mainWindow?.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow?.show();
    mainWindow?.focus();
  });
  refreshTrayMenu();
}

/**
 * 退出前同步保存字幕、关闭后端服务并释放所有窗口与托盘资源。
 */
async function gracefulShutdownAndQuit(): Promise<void> {
  if (isQuitting) {
    return;
  }
  isQuitting = true;

  await postBackendAction("/api/system/shutdown", 3000);

  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
    backendProcess = null;
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.destroy();
    overlayWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
    mainWindow = null;
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
  app.quit();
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

  mainWindow.on("close", (evt) => {
    if (!isQuitting) {
      evt.preventDefault();
      void gracefulShutdownAndQuit();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

/**
 * 创建透明置顶实时字幕悬浮窗口。
 */
function createOverlayWindow(): void {
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const width = 780;
  const height = 220;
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

  ipcMain.handle("app:sync-running-state", (_evt, running: boolean) => {
    sessionRunning = Boolean(running);
    refreshTrayMenu();
  });

  ipcMain.handle("app:open-external-url", async (_evt, url: string) => {
    if (typeof url === "string" && url.startsWith("https://")) {
      await shell.openExternal(url);
    }
  });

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
  createTray();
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
