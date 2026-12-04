// Vite builds the frontend into dist/, which the backend serves. In development (npm run dev)
// Vite serves the pages itself and passes /api and the /ws WebSocket on to the backend.
import { defineConfig } from "vitest/config";

const BACKEND = "127.0.0.1:8765";

export default defineConfig({
  server: {
    port: 5173, // the backend allows this origin (backend/app/server.py, VITE_DEV_PORT)
    strictPort: true,
    proxy: {
      "/api": `http://${BACKEND}`,
      "/ws": { target: `ws://${BACKEND}`, ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
