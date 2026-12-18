import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "test/fixtures/**"],
    // Many tests use real git repositories and wait for the disk, which is slow when all run at once.
    testTimeout: 30_000,
    // Reports are dated in local time. No test sends traces, also when the terminal has the keys.
    // A run in a test stops no process and removes no temp folder: other tests use them.
    env: { TZ: "UTC", OMEGA_FI_TRACING: "off", NIGHTAUDIT_KEEP_LEFTOVERS: "1" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
    },
  },
});
