import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runtime smoke test inside Cloudflare's local workerd (no external network).
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["test/worker.spec.ts"],
    exclude: ["node_modules/**", ".tooling/**"],
  },
});
