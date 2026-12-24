import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import path from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.resolve(rootDir, "package.json"), "utf8")) as { version: string };

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["assets/stackport_logo.svg"],
      manifest: {
        name: "STACKPORT VPS Manager",
        short_name: "STACKPORT",
        description: "Run multiple small projects on one VPS with project routing, credentials, logs, system checks, and Nginx publishing.",
        theme_color: "#0b0d14",
        background_color: "#0b0d14",
        display: "standalone",
        // The id is what installed copies already have, so they stay the same app.
        id: "/",
        scope: "/",
        start_url: "/overview",
        // Long-pressing the icon. Android shows the first three or four.
        shortcuts: [
          { name: "Projects", url: "/projects", icons: [{ src: "shortcut-projects.png", sizes: "96x96", type: "image/png" }] },
          { name: "New project", url: "/projects?new=1", icons: [{ src: "shortcut-new.png", sizes: "96x96", type: "image/png" }] },
          { name: "Activity", url: "/activity", icons: [{ src: "shortcut-activity.png", sizes: "96x96", type: "image/png" }] },
          { name: "Server health", url: "/server/health", icons: [{ src: "shortcut-server.png", sizes: "96x96", type: "image/png" }] },
        ],
        icons: [
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
          { src: "maskable-icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __DEPLOY_COMMIT__: JSON.stringify(process.env.STACKPORT_COMMIT || pkg.version) },
  css: {
    modules: {
      localsConvention: "camelCaseOnly",
    },
    preprocessorOptions: {
      scss: {
        silenceDeprecations: ["import"],
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/socket.io": {
        target: "http://localhost:3000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
