import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, readFuseDirectory, readFuseFile } from "@poe-platform/safe-fs/core";
import { readDocumentReadonly, readMergedDocumentReadonly, writeScope } from "@poe-code/poe-code-config-rust";

test("native configuration storage shares the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeScope(fs, "/home/config.json", "core", { global: true, value: "global" });
  await writeScope(fs, "/project/config.json", "core", { value: "project" });
  assert.deepEqual(await readMergedDocumentReadonly(fs, "/home/config.json", "/project/config.json"),
    { core: { global: true, value: "project" } });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/config.json"))),
    { core: { global: true, value: "global" } });
  await assert.rejects(readDocumentReadonly(fs, "/invalid\0.json"),
    error => error.constructor === FsError && error.code === "EINVAL");
  await assert.rejects(writeScope(fs, "/invalid\0.json", "core", { value: "invalid" }),
    error => error.constructor === FsError && error.code === "EINVAL");
  assert.deepEqual((await readFuseDirectory(fs, "/home")).map(entry => entry.name),
    [new TextEncoder().encode("config.json")]);
});
