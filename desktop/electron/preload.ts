import { contextBridge, ipcRenderer } from "electron";

/**
 * 向渲染层暴露的桌面端原生桥接能力接口。
 */
export interface FltDesktopBridge {
  getBackendUrl: () => Promise<string>;
  setOverlayVisible: (visible: boolean) => Promise<boolean>;
  setOverlayClickThrough: (enabled: boolean) => Promise<boolean>;
  getOverlayBounds: () => Promise<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>;
  setOverlayBounds: (bounds: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }) => Promise<void>;
  openGlossaryFileDialog: () => Promise<{ filename: string; content: string } | null>;
  openExternalUrl: (url: string) => Promise<void>;
  syncRunningState: (running: boolean) => Promise<void>;
  onClickThroughChanged: (callback: (enabled: boolean) => void) => () => void;
  onOverlayVisibleChanged: (callback: (visible: boolean) => void) => () => void;
}

const bridge: FltDesktopBridge = {
  getBackendUrl: () => ipcRenderer.invoke("app:get-backend-url"),
  setOverlayVisible: (visible) => ipcRenderer.invoke("overlay:set-visible", visible),
  setOverlayClickThrough: (enabled) => ipcRenderer.invoke("overlay:set-click-through", enabled),
  getOverlayBounds: () => ipcRenderer.invoke("overlay:get-bounds"),
  setOverlayBounds: (bounds) => ipcRenderer.invoke("overlay:set-bounds", bounds),
  openGlossaryFileDialog: () => ipcRenderer.invoke("dialog:open-glossary-file"),
  openExternalUrl: (url) => ipcRenderer.invoke("app:open-external-url", url),
  syncRunningState: (running) => ipcRenderer.invoke("app:sync-running-state", running),
  onClickThroughChanged: (callback) => {
    const handler = (_evt: Electron.IpcRendererEvent, enabled: boolean) => callback(enabled);
    ipcRenderer.on("overlay:click-through-changed", handler);
    return () => ipcRenderer.removeListener("overlay:click-through-changed", handler);
  },
  onOverlayVisibleChanged: (callback) => {
    const handler = (_evt: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
    ipcRenderer.on("overlay:visible-changed", handler);
    return () => ipcRenderer.removeListener("overlay:visible-changed", handler);
  },
};

contextBridge.exposeInMainWorld("fltDesktop", bridge);
