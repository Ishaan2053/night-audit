import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "test/fixtures/**"],
    // Many tests use real git repositories and wait for the disk, which is slow when all run at once.
    testTimeout: 30_000,
    // Reports are dated in local time. No test sends traces, also when the terminal has the keys.
    env: { TZ: "UTC", OMEGA_FI_TRACING: "off" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
    },
  },
});
