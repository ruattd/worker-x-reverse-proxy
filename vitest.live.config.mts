import { defineConfig } from "vitest/config";

// These tests hit the real X service. Keep them separate from the default
// offline suite so ordinary CI runs never depend on external network access.
export default defineConfig({
  test: {
    include: ["test/live/**/*.live.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
