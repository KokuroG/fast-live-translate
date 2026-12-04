/// <reference types="vite/client" />
import type { FltDesktopBridge } from "../electron/preload";

declare global {
  interface Window {
    fltDesktop?: FltDesktopBridge;
  }
}
