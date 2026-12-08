import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createFileSystem, createMemoryFileSystem, createNodeFileSystemAdapterRegistry,
  FsError, MemoryFileSystem, type MemoryFileSystemOptions,
} from "poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

const storageFull = (error: unknown): boolean => error instanceof FsError && error.code === "ENOSPC";

for (const [name, create] of [
  ["constructor", (options?: MemoryFileSystemOptions) => new MemoryFileSystem(options)],
  ["factory", (options?: MemoryFileSystemOptions) => createMemoryFileSystem(options)],
  ["configuration", (options?: MemoryFileSystemOptions) => createFileSystem({ type: "memory", ...(options === undefined ? {} : { options }) }, { registry: createNodeFileSystemAdapterRegistry() })],
] as const) {
  test(`default ${name} permits metadata growth beyond the former implicit quota`, async () => {
    const filesystem = await create();
    for (let index = 0; index < 4_999; index++) await filesystem.mkdir(`/d${index}`);
    await filesystem.mkdir("/overflow");
    assert.equal((await filesystem.readdir("/")).length, 5_000);
    await filesystem.rmdir!("/d0");
    await filesystem.mkdir("/replacement");
  });
  test(`explicit ${name} metadata quota rejects growth and reclaims removed entries`, async () => {
    const filesystem = await create({ maxMetadataUnits: 3 });
    await filesystem.mkdir("/first");
    await assert.rejects(filesystem.mkdir("/overflow"), storageFull);
    assert.deepEqual((await filesystem.readdir("/")).map(entry => entry.name), ["first"]);
    await filesystem.rmdir!("/first");
    await filesystem.mkdir("/replacement");
    assert.deepEqual((await filesystem.readdir("/")).map(entry => entry.name), ["replacement"]);
  });
}

test("new Shell executions and borrowed replacements reset work, not Memory storage", async context => {
  const filesystem = await createFileSystem({
    type: "memory", options: { maxFileBytes: 0, maxRetainedBytes: 32, maxMetadataUnits: 3 },
  }, { registry: createNodeFileSystemAdapterRegistry() });
  const commands = new CommandRegistry([{ name: "seed", async execute({ fs, args, signal }) {
    await mkdirFusePath(fs, args[0]!, { signal });
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs: filesystem.fuse!, commands, limits: { maxFileSystemOperations: 16 } });
  context.after(() => shell.dispose());
  assert.equal((await shell.exec("seed /first")).exitCode, 0);
  const full = await shell.exec("seed /second");
  assert.equal(full.exitCode, 1);
  assert.ok(full.stderr.includes("ENOSPC"));
  const replacement = createMemoryFileSystem({ maxMetadataUnits: 3 });
  assert.equal((await shell.exec("seed /other", { fs: replacement.fuse! })).exitCode, 0);
  const replacementFull = await shell.exec("seed /extra", { fs: replacement.fuse! });
  assert.equal(replacementFull.exitCode, 1);
  assert.ok(replacementFull.stderr.includes("ENOSPC"));
  assert.deepEqual((await filesystem.readdir("/")).map(entry => entry.name), ["first"]);
  assert.deepEqual((await replacement.readdir("/")).map(entry => entry.name), ["other"]);
  await shell.dispose();
  await assert.rejects(filesystem.mkdir("/after-dispose"), storageFull);
  await filesystem.rmdir!("/first");
  await filesystem.mkdir("/reclaimed");
});
