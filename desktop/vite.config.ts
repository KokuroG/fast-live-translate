import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 剔除 @fontsource 字体样式中的旧版 .woff 回退声明，仅保留体积更小的 .woff2 格式。
 */
function stripLegacyWoffPlugin(): Plugin {
  return {
    name: "strip-legacy-woff",
    enforce: "pre",
    transform(code, id) {
      const normalized = id.replace(/\\/g, "/");
      if (normalized.includes("@fontsource/") && normalized.endsWith(".css")) {
        const stripped = code.replace(
          /,\s*url\([^)]+\.woff(?:\?[^)]*)?\)\s*format\(['"]woff['"]\)/g,
          "",
        );
        return { code: stripped, map: null };
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [stripLegacyWoffPlugin(), react()],
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  optimizeDeps: {
    exclude: ["input-switch-polyfill"],
  },
  build: {
    target: "esnext",
    outDir: "dist",
  },
});
