import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, ".") } },
  test: {
    environment: "node",
    testTimeout: 30_000,
    include: ["tests/**/*.test.{ts,tsx}"],
  },
});
