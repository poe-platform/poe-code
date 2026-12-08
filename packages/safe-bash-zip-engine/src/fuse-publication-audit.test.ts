import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext, type FuseEntry } from "safe-bash-contracts";
import { DEFAULT_ARCHIVE_LIMITS, type Budget } from "safe-bash-io-engine/commands/archive/internal";
import { publishZip, ZipScope } from "./zip/safety.js";
import { publishZipVolumes } from "./zip/volumes.js";
import { inspectZipMoveSource, removeZipSources } from "./zip/move.js";

function context(fs: CommandContext["fs"], signal = new AbortController().signal): CommandContext {
  return { fs, command: "zip", args: [], env: {}, cwd: "/", signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} } };
}

test("ZIP rejects unsupported hardlink preservation before staging or publication", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/a.zip", Uint8Array.of(9));
  await backing.link!("/a.zip", "/alias.zip");
  const core = backing.fuse!;
  let reads = 0, staged = 0, published = 0;
  const fs = { ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) { staged++; return core.createAnonymous!(...args); },
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) { published++; return core.publish!(...args); },
  };
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  try {
    const parent = (await scope.stat("/"))!;
    const existing = (await scope.stat("/a.zip"))!;
    await assert.rejects(publishZip(scope, { output: "/a.zip", parent: "/", parentName: "/", parentStat: { ...parent, attr: { ...parent.attr, preserveIdentityPublication: false } },
      existing: { ...existing, attr: { ...existing.attr, preserveIdentityPublication: false } },
      source: { async *[Symbol.asyncIterator]() { reads++; yield Uint8Array.of(1); } }, validate: async () => {},
    }), /identity|hardlink/);
    assert.deepEqual({ reads, staged, published }, { reads: 0, staged: 0, published: 0 });
    assert.deepEqual(await backing.readFile("/alias.zip"), Uint8Array.of(9));
  } finally { await scope.close(); await core.destroy(); }
});

for (const split of [false, true]) test(`ZIP publication rejects parent replacement during commit, split=${split}`, async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/output");
  await backing.writeFile("/output/a.zip", Uint8Array.of(9));
  const core = backing.fuse!, publish = core.publish!.bind(core);
  const fs = { ...core, async publish(...args: Parameters<typeof publish>) {
    await backing.rename("/output", "/held");
    await backing.mkdir("/output");
    await backing.writeFile("/output/a.zip", Uint8Array.of(8));
    return publish(...args);
  } };
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  try {
    const prepared = { output: "/output/a.zip", parent: "/output", parentName: "/output",
      parentStat: (await scope.stat("/output"))!, existing: await scope.stat("/output/a.zip"), bytes: Uint8Array.of(1) };
    await assert.rejects(split ? publishZipVolumes(scope, prepared, [Uint8Array.of(1)], [], async () => {}) : publishZip(scope, prepared), { code: "EAGAIN" });
    assert.deepEqual(await backing.readFile("/held/a.zip"), Uint8Array.of(9));
    assert.deepEqual(await backing.readFile("/output/a.zip"), Uint8Array.of(8));
  } finally { await scope.close(); await core.destroy(); }
});

for (const split of [false, true]) test(`ZIP retires a publication acquired after cancellation, split=${split}`, async () => {
  const backing = new MemoryFileSystem();
  const core = backing.fuse!, controller = new AbortController(), reason = new Error("committed then cancelled");
  let published: FuseEntry | undefined, forgotten = 0;
  const fs = { ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) { published = await core.publish!(...args); controller.abort(reason); return published; },
    async forget(...args: Parameters<typeof core.forget>) { if (args[0] === published?.ino) forgotten += args[1]; return core.forget(...args); },
  };
  const scope = new ZipScope(context(fs, controller.signal), DEFAULT_ARCHIVE_LIMITS);
  try {
    const prepared = { output: "/a.zip", parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!, existing: undefined, bytes: Uint8Array.of(1) };
    await assert.rejects(split ? publishZipVolumes(scope, prepared, [Uint8Array.of(1)], [], async () => {}) : publishZip(scope, prepared), error => error === reason);
    assert.equal(forgotten, 1);
    assert.deepEqual(await backing.readFile("/a.zip"), Uint8Array.of(1));
  } finally { await scope.close(); await core.destroy(); }
});

test("ZIP move removal refuses a parent swapped after its last observation", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/input"); await backing.writeFile("/input/a", Uint8Array.of(1));
  const core = backing.fuse!, fs = { ...core, async unlink(...args: Parameters<NonNullable<typeof core.unlink>>) {
    await backing.rename("/input", "/held"); await backing.mkdir("/input"); await backing.writeFile("/input/a", Uint8Array.of(8));
    return core.unlink!(...args);
  } };
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  let warning = "";
  try {
    const source = await inspectZipMoveSource(scope, "/input/a", "a");
    await removeZipSources(scope, [source], { async output(text: string) { warning += text; } } as Budget, false);
    assert.match(warning, /error deleting a/);
    assert.deepEqual(await backing.readFile("/held/a"), Uint8Array.of(1));
    assert.deepEqual(await backing.readFile("/input/a"), Uint8Array.of(8));
  } finally { await scope.close(); await core.destroy(); }
});
