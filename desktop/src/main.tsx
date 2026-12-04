import "@fontsource/noto-sans-sc/400.css";
import "@fontsource/noto-sans-sc/500.css";
import "@fontsource/noto-sans-sc/700.css";
import "@fontsource/noto-serif-sc/600.css";
import "@fontsource/noto-serif-sc/700.css";
import "./styles/tokens.css";
import "./styles/global.css";

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ControlApp } from "./control/ControlApp";
import { OverlayApp } from "./overlay/OverlayApp";

// 特性检测：仅在浏览器不支持原生 HTML switch 属性时动态加载 polyfill
if (typeof HTMLInputElement !== "undefined" && !("switch" in HTMLInputElement.prototype)) {
  void import("input-switch-polyfill");
}

function RootRouter() {
  const [hash, setHash] = useState(() => window.location.hash);

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  if (hash.startsWith("#/overlay")) {
    return <OverlayApp />;
  }
  return <ControlApp />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootRouter />
  </StrictMode>,
);
