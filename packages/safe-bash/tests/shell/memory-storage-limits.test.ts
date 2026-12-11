import { mkdirFusePath, readFuseDirectory, rmdirFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createFileSystem, createMemoryFuseFileSystem, createNodeFileSystemAdapterRegistry,
  FsError, type MemoryFileSystemOptions,
} from "@poe-code/safe-fs";

import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

const storageFull = (error: unknown): boolean => error instanceof FsError && error.code === "ENOSPC";

for (const [name, create] of [
  ["factory", (options?: MemoryFileSystemOptions) => createMemoryFuseFileSystem(options)],
  ["configuration", (options?: MemoryFileSystemOptions) => createFileSystem({ type: "memory", ...(options === undefined ? {} : { options }) }, { registry: createNodeFileSystemAdapterRegistry() })],
] as const) {
  test(`default ${name} permits metadata growth beyond the former implicit quota`, async () => {
    const filesystem = await create();
    for (let index = 0; index < 4_999; index++) await mkdirFusePath(filesystem, `/d${index}`);
    await mkdirFusePath(filesystem, "/overflow");
    assert.equal((await readFuseDirectory(filesystem, "/")).length, 5_000);
    await rmdirFusePath(filesystem, "/d0");
    await mkdirFusePath(filesystem, "/replacement");
  });
  test(`explicit ${name} metadata quota rejects growth and reclaims removed entries`, async () => {
    const filesystem = await create({ maxMetadataUnits: 4 });
    await mkdirFusePath(filesystem, "/first");
    await assert.rejects(mkdirFusePath(filesystem, "/overflow"), storageFull);
    assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)), ["first"]);
    await rmdirFusePath(filesystem, "/first");
    await mkdirFusePath(filesystem, "/replacement");
    assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)), ["replacement"]);
  });
}

test("new Shell executions and borrowed replacements reset work, not Memory storage", async context => {
  const filesystem = await createFileSystem({
    type: "memory", options: { maxFileBytes: 0, maxRetainedBytes: 32, maxMetadataUnits: 4 },
  }, { registry: createNodeFileSystemAdapterRegistry() });
  const commands = new CommandRegistry([{ name: "seed", async execute({ fs, args, signal }) {
    await mkdirFusePath(fs, args[0]!, { signal });
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs: filesystem, commands, limits: { maxFileSystemOperations: 16 } });
  context.after(() => shell.dispose());
  assert.equal((await shell.exec("seed /first")).exitCode, 0);
  const full = await shell.exec("seed /second");
  assert.equal(full.exitCode, 1);
  assert.ok(full.stderr.includes("ENOSPC"));
  const replacement = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  assert.equal((await shell.exec("seed /other", { fs: replacement })).exitCode, 0);
  const replacementFull = await shell.exec("seed /extra", { fs: replacement });
  assert.equal(replacementFull.exitCode, 1);
  assert.ok(replacementFull.stderr.includes("ENOSPC"));
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)), ["first"]);
  assert.deepEqual((await readFuseDirectory(replacement, "/")).map(entry => new TextDecoder().decode(entry.name)), ["other"]);
  await shell.dispose();
  await assert.rejects(mkdirFusePath(filesystem, "/after-dispose"), storageFull);
  await rmdirFusePath(filesystem, "/first");
  await mkdirFusePath(filesystem, "/reclaimed");
});
