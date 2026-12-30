import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";
import { adminInitialization } from "./dev/initialization.ts";
import { adminBasePath } from "./dev/base-path.ts";

const root = fileURLToPath(new URL(".", import.meta.url));
const backend = process.env.PERPAY_DEV_API_URL ?? "http://localhost:6190";

// Browser tests keep an isolated DOM and the application fixtures by default.
// These tests exercise pure logic, Vite plugins or the server renderer.
const nodeTests = [
  "test/admin-scope-labels.test.ts",
  "test/conflict-comparison.test.ts",
  "test/official-composition.test.ts",
  "test/origin.test.ts",
  "test/session-device.test.ts",
  "test/webhook-actions.test.ts",
  "test/dev-base-path.test.ts",
  "test/dev-initialization.test.ts",
  "test/checkout-copy-sources.test.tsx",
];

export default defineConfig({
  root,
  base: "/admin/",
  plugins: [
    adminBasePath(),
    adminInitialization(backend),
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: "../web-dist/admin",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2023",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (/[\\/]node_modules[\\/](?:react|react-dom|react-router|scheduler)[\\/]/.test(id)) {
            return "vendor-react";
          }
          if (/[\\/]node_modules[\\/]@tanstack[\\/]/.test(id)) {
            return "vendor-tanstack";
          }
          if (/[\\/]node_modules[\\/](?:@base-ui|@floating-ui)[\\/]/.test(id)) {
            return "vendor-ui";
          }
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 6191,
    strictPort: true,
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (proxyRequest, request) => {
            const origin = request.headers.origin;
            if (
              origin === "http://127.0.0.1:6191" ||
              origin === "http://localhost:6191"
            ) {
              proxyRequest.setHeader("origin", new URL(backend).origin);
            }
          });
        },
      },
      "/checkout": { target: backend, changeOrigin: true },
      "/assets/app": { target: backend, changeOrigin: true },
      "/assets/checkout": { target: backend, changeOrigin: true },
    },
  },
  test: {
    projects: [
      { extends: true, test: { name: "node", environment: "node", include: nodeTests } },
      {
        extends: true,
        test: {
          name: "browser",
          environment: "jsdom",
          setupFiles: ["./test/setup.ts"],
          include: ["test/**/*.test.{ts,tsx}"],
          exclude: [...configDefaults.exclude, ...nodeTests],
        },
      },
    ],
    clearMocks: true,
    restoreMocks: true,
    maxWorkers: 4,
    testTimeout: 15000,
  },
});
