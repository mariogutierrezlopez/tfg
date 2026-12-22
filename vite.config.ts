import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // Los dos cargan sus propios ficheros auxiliares (WebAssembly y worker) por ruta relativa.
  optimizeDeps: { exclude: ["onnxruntime-web", "maplibre-gl"] },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60_000 },
  worker: { format: "es" },
  build: { chunkSizeWarningLimit: 1600 },
});
