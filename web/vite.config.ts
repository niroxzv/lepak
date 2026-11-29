import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { createReadStream, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const synthetic = path.resolve(here, "../engine/fixtures/synthetic");

const MIME: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".gz": "application/octet-stream",
  ".bin": "application/octet-stream",
};

/** Dev only: serves ../engine/fixtures/synthetic/ at /data-synthetic/ (no content-encoding, so .gz arrives as bytes). */
function syntheticData(): Plugin {
  return {
    name: "lepak-synthetic-data",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/data-synthetic", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
        const file = path.normalize(path.join(synthetic, rel));
        if (!file.startsWith(synthetic) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("Content-Type", MIME[path.extname(file)] ?? "application/octet-stream");
        res.setHeader("Cache-Control", "no-store");
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), syntheticData()],
  resolve: {
    alias: {
      "@engine": path.resolve(here, "../engine/src"),
      "@shared": path.resolve(here, "../shared"),
    },
  },
  server: {
    fs: { allow: [".."] },
    // wrangler pages dev (brief D). changeOrigin stays false so Origin/Host pass the CSRF check; 127.0.0.1 because wrangler binds IPv4 only
    proxy: { "/api": { target: "http://127.0.0.1:8788", changeOrigin: false } },
  },
  worker: { format: "es" },
  build: { target: "es2022", sourcemap: false },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
