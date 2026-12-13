import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-platform/safe-fs/core";
import { discoverWorkflowDocs, ensureSafeRunLogDir } from "@poe-code/agent-harness-tools-rust";

test("native harness discovery and logs share the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.poe-code/workflows", { recursive: true });
  await writeFuseFile(fs, "/repo/.poe-code/workflows/review.md", new TextEncoder().encode("Review"));
  const options = { cwd: "/repo", homeDir: "/home/user", subDirectory: "workflows", fs };
  assert.deepEqual(await discoverWorkflowDocs(options), ["/repo/.poe-code/workflows/review.md"]);
  const logs = { planPath: "/repo/plan.md", runner: "ralph", homeDir: "/home/user", fs };
  const directory = await ensureSafeRunLogDir(logs);
  assert.deepEqual(await readFuseDirectory(fs, directory), []);
  await assert.rejects(discoverWorkflowDocs({ ...options, cwd: "/invalid\0" }),
    error => error.constructor === FsError && error.code === "EINVAL");
  await assert.rejects(ensureSafeRunLogDir({ ...logs, homeDir: "/invalid\0" }),
    error => error.constructor === FsError && error.code === "EINVAL");
});
