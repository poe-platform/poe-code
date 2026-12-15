import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    globals: true,
    pool: "threads",
    maxWorkers: 2,
    testTimeout: 30000,
    projects: [
      {
        extends: true,
        test: {
          name: "image-operations",
          include: ["src/**/*.test.ts"],
          exclude: ["src/cache-defaults.test.ts", "src/tmpdir.test.ts"],
          isolate: false
        }
      },
      {
        extends: true,
        test: {
          name: "storage-defaults",
          include: ["src/cache-defaults.test.ts", "src/tmpdir.test.ts"]
        }
      }
    ]
  }
});
