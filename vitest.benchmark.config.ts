import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/storage/benchmarks/*.benchmark.ts"],
    testTimeout: 600_000,
  },
});
