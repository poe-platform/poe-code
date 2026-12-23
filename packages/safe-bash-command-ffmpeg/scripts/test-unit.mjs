import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const files = readdirSync(new URL("../src", import.meta.url))
  .filter(file => file.endsWith(".test.ts")).sort().map(file => `src/${file}`);
assert.ok(files.length, "No FFmpeg unit tests found");

// Shared imports keep startup cheap, but retaining the entire suite in one
// process exhausts Node's heap. Exit between batches to release test state.
for (let start = 0; start < files.length; start += 250) {
  const result = spawnSync(process.execPath, [
    "--import", "tsx", "--test", "--test-concurrency=4",
    "--experimental-test-isolation=none", ...files.slice(start, start + 250)
  ], { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}
