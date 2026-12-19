import { defineConfig } from "vitest/config";

// Fast, deterministic unit/contract tests. X is replaced by a scripted fetch,
// so these tests run in plain Node and need no browser, login, or secret.
export default defineConfig({
  test: {
    include: ["test/**/*.spec.ts"],
    exclude: ["test/worker.spec.ts", "test/live/**", "node_modules/**", ".tooling/**"],
    environment: "node",
    testTimeout: 20_000,
  },
});
