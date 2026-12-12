import assert from "node:assert/strict";
import * as fs from "node:fs";

export function discoverTests(root, fileSystem = fs) {
  // SafeFS runs its backend suites in its own package. Keep Shell/FUSE integration here.
  const files = fileSystem.globSync(["tests/**/*.test.ts", "src/commands/op/op.test.ts"], {
    cwd: root,
    exclude: path => path === "tests/fs" || path.startsWith("tests/fs/"),
  }).sort();
  assert.ok(files.length > 0, "No test files found");
  return files;
}
