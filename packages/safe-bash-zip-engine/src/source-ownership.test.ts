import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { openZipSource, publishZip, ZipScope } from "./zip/safety.js";

function context(fs: FuseFileSystem): CommandContext {
  return { command: "zip", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal };
}

for (const mutation of ["growth", "shrink", "mtime", "rename"] as const) {
  for (const range of [false, true]) test(`ZIP retained ${range ? "range" : "stream"} rejects source ${mutation}`, async () => {
    const backing = createMemoryFileSystem();
    await backing.writeFile("/a", Uint8Array.of(1, 2, 3));
    const fs = backing.fuse!;
    let changed = false;
    const view: FuseFileSystem = { ...fs, async read(...args) {
      const bytes = await fs.read(...args);
      if (!changed) {
        changed = true;
        if (mutation === "growth") await backing.writeFile("/a", new Uint8Array(4));
        else if (mutation === "shrink") await backing.writeFile("/a", new Uint8Array(2));
        else if (mutation === "mtime") await backing.utimes!("/a", 0, 1000);
        else { await backing.rename("/a", "/moved"); await backing.writeFile("/a", Uint8Array.of(9)); }
      }
      return bytes;
    } };
    const scope = new ZipScope(context(view), settings({}));
    try {
      if (range) {
        const input = await openZipSource(scope, "/a");
        try { await assert.rejects(input.source.read(0, 3), /archive changed/); }
        finally { await input.close(); }
      } else await assert.rejects(collectBytes(scope.input("/a", false, (await scope.stat("/a"))!), {}), /source changed/);
    } finally { await scope.close(); }
  });
}

for (const failure of ["source", "race", "limit"] as const) test(`ZIP atomic publication preserves destination on ${failure}`, async () => {
  const fs = createMemoryFileSystem();
  const scope = new ZipScope(context(fs.fuse!), settings({ limits: { maxArchiveBytes: 3 } }));
  const source = (async function* () {
    yield new Uint8Array(failure === "limit" ? 4 : 2);
    if (failure === "source") throw new Error("source changed");
    if (failure === "race") await fs.writeFile("/out.zip", Uint8Array.of(42));
  })();
  try {
    await assert.rejects(publishZip(scope, { output: "/out.zip", parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!, existing: undefined, source }));
    if (failure === "race") assert.deepEqual(await fs.readFile("/out.zip"), Uint8Array.of(42));
    else await assert.rejects(fs.stat("/out.zip"), { code: "ENOENT" });
  } finally { await scope.close(); }
});

test("ZIP retained archive bounds range reads independently of whole-file memory limits", async () => {
  const backing = createMemoryFileSystem();
  await backing.writeFile("/a", new Uint8Array(1024).fill(1));
  const scope = new ZipScope(context(backing.fuse!), settings({ limits: { maxBufferedFileBytes: 1, maxInputMemoryBytes: 1, chunkSize: 512 } }));
  try {
    const input = await openZipSource(scope, "/a");
    assert.deepEqual(await input.source.read(0, 1024), new Uint8Array(512).fill(1));
    for (const [offset, length] of [[-1, 1], [0, -1], [1025, 0], [0, 1025], [0.5, 1], [0, Infinity]]) {
      await assert.rejects(input.source.read(offset!, length!), /invalid archive range/);
    }
    await input.close();
    await assert.rejects(input.source.read(0, 1), /closed/);
  } finally { await scope.close(); }
});
