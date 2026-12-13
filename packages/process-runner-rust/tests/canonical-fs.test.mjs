import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
import { downloadWorkspace, uploadWorkspace } from "@poe-code/process-runner-rust";

test("native workspace transfers share the caller's public SafeFS runtime", async t => {
  const local = createMemoryFuseFileSystem();
  const remote = createMemoryFuseFileSystem();
  t.after(async () => { await local.destroy(); await remote.destroy(); });
  const env = { cwd: "/repo", uploadDir: "/upload", workspaceDir: "/workspace", fs: local, remoteFs: remote };
  await mkdirFusePath(local, "/repo");
  const original = new Uint8Array([0, 255, 128]);
  await writeFuseFile(local, "/repo/data.bin", original);
  assert.equal((await uploadWorkspace(env, {})).files, 1);
  assert.deepEqual(await readFuseFile(remote, "/workspace/data.bin"), original);
  const changed = new Uint8Array([3, 2, 1]);
  await writeFuseFile(remote, "/workspace/data.bin", changed);
  assert.deepEqual(await downloadWorkspace(env, { conflictPolicy: "refuse" }),
    { files: 1, bytes: changed.length, conflicts: [] });
  assert.deepEqual(await readFuseFile(local, "/repo/data.bin"), changed);
  await assert.rejects(uploadWorkspace({ ...env, cwd: "/invalid\0" }, {}),
    error => error.constructor === FsError && error.code === "EINVAL");
  await assert.rejects(downloadWorkspace({ ...env, workspaceDir: "/invalid\0" }, { conflictPolicy: "refuse" }),
    error => error.constructor === FsError && error.code === "EINVAL");
  assert.deepEqual((await readFuseDirectory(local, "/repo")).map(entry => entry.name),
    [new TextEncoder().encode("data.bin")]);
});
