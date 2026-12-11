import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";

const execute = promisify(execFile);
const require = createRequire(import.meta.url);

// Two-CPU Linux ARM64 hosts need over 30 seconds for the full Worker workload.
// Leave headroom for contention, plus compilation and cleanup outside the child.
for (const operation of ["real", "seek"]) test(`repeated Worker termination releases pending native ${operation} promise allocations`, { timeout: 150000 }, async context => {
  if (process.platform !== "linux" || !process.report.getReport().header.glibcVersionRuntime) {
    return context.skip("live allocation accounting requires Linux/glibc");
  }
  const out = new URL("../../../../out/", import.meta.url);
  await mkdir(out, { recursive: true });
  const directory = await mkdtemp(fileURLToPath(new URL("safe-fs-pending-memory-", out)));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const observer = `${directory}/allocator-stats.node`;
  await execute("cc", ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", "-fPIC", "-shared", "-DNAPI_VERSION=6",
    `-I${require("node-api-headers").include_dir}`,
    fileURLToPath(new URL("fixtures/allocator-stats.c", import.meta.url)), "-o", observer],
  { env: { ...process.env, TMPDIR: directory } });
  const { stdout, stderr } = await execute(process.execPath, ["--expose-gc",
    fileURLToPath(new URL("fixtures/native-pending-memory.mjs", import.meta.url)), observer, operation], { timeout: 120000, killSignal: "SIGKILL" });
  context.diagnostic(stdout.trim());
  assert.equal(stderr, "");
});
