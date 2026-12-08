import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    globalSetup: ["test/setup/buildDist.ts"],
    // Server tests run real HiGHS solves in worker threads; under a fully
    // parallel run, some API tests can exceed the 5 s default.
    testTimeout: 30_000,
  },
});
