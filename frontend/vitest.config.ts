import path from "node:path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [
    react(),
    {
      name: "server-only-noop",
      resolveId(id) {
        if (id === "server-only") return "\0server-only"
      },
      load(id) {
        if (id === "\0server-only") return ""
      },
    },
  ],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, ".") } },
  test: {
    environment: "jsdom",
    testTimeout: 30_000, // a busy machine is slow, not wrong
    include: ["tests/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
  },
})
