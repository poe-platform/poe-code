import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, mkdirFusePath, readFuseFile } from "@poe-platform/safe-fs/core";
import { configMutation, createConfigTransaction, runMutations } from "@poe-code/config-mutations-rust";

test("native configuration mutations share the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/home");
  await runMutations([configMutation.merge({ target: "~/settings.json", value: { enabled: true } })],
    { fs, homeDir: "/home" });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/settings.json"))),
    { enabled: true });
  const transaction = createConfigTransaction(fs);
  try {
    await runMutations([configMutation.merge({ target: "~/settings.json", value: { enabled: false } })],
      { fs: transaction.fs, homeDir: "/home" });
    assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/settings.json"))),
      { enabled: true });
    await transaction.commit();
  } finally {
    await transaction.destroy();
  }
  await assert.rejects(runMutations([
    configMutation.merge({ target: "~/invalid\0.json", value: { enabled: false } })
  ], { fs, homeDir: "/home" }), error => error.constructor === FsError && error.code === "EINVAL");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/settings.json"))),
    { enabled: false });
});
