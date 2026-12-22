import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createReadStream, existsSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const engine = join(import.meta.dirname, ".wrangler", "flare-office-v1");
const enabled = existsSync(engine);
const names = [
  "zeta.js", "soffice.js", "soffice.data.js.metadata",
  ...[0, 1, 2, 3].map((i) => `soffice.wasm.${i}.bin`),
  ...[0, 1].map((i) => `soffice.data.${i}.bin`),
];

export default defineConfig(({ mode }) => ({
  define: { "import.meta.env.FLARE_OFFICE_WASM": JSON.stringify(enabled) },
  plugins: [react(), {
    name: "private-office-assets",
    writeBundle() {
      if (!enabled) return;
      const out = join(import.meta.dirname, "dist", "office-engine");
      mkdirSync(out, { recursive: true });
      for (const file of names) copyFileSync(join(engine, file), join(out, file));
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split("?")[0];
        if ((path === "/office/edit" && new URL(req.url!, "http://localhost").searchParams.get("desktop") === "1") || path === "/office-engine/soffice.js") {
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
        }
        const file = names.find((name) => path === `/office-engine/${name}`);
        if (!enabled || !file) return next();
        res.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        createReadStream(join(engine, file)).on("error", next).pipe(res);
      });
    },
  }],
  build: { outDir: "dist", sourcemap: false },
  server: {
    host: "127.0.0.1",
    // Browser tests must never fall through to a developer's Worker.
    proxy: mode === "test" ? undefined : { "/api": "http://127.0.0.1:8787" },
  },
}));
