import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

for (const source of ["source", "./source", "alias/source"]) {
  test(`compare skips a matching source entry through ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/source", Uint8Array.of(42), { mode: 0o755 });
    await symlinkFusePath(fs, "/", "/alias");
    const before = await statFusePath(fs, "/source");
    const mutate = t.mock.fn(() => { throw new Error("matching comparison must not mutate files"); });
    const host = { ...fs, create: mutate, unlink: mutate, rename: mutate, write: mutate, setattr: mutate };

    assert.deepEqual(await run(["-Cbv", source, "/source"], host, { identity: { uid: 0, gid: 0 } }), {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal((await statFusePath(fs, "/source")).ino, before.ino);
    assert.deepEqual(await readFuseFile(fs, "/source"), Uint8Array.of(42));
    assert.equal(mutate.mock.callCount(), 0);
    await assert.rejects(statFusePath(fs, "/source~"), { code: "ENOENT" });
  });
}

for (const flags of [[], ["-C", "-m600"], ["-C", "-o1"], ["-C", "-g1"]]) {
  test(`same entry still rejects when copying is required: ${flags.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/source", Uint8Array.of(42), { mode: 0o755 });
    const before = await statFusePath(fs, "/source");
    assert.deepEqual(await run([...flags, "source", "./source"], fs), {
      exitCode: 1, stdout: "", stderr: "install: 'source' and './source' are the same file\n",
    });
    assert.deepEqual(await statFusePath(fs, "/source"), before);
    assert.deepEqual(await readFuseFile(fs, "/source"), Uint8Array.of(42));
  });
}

test("compare cannot skip the same entry without caller identity", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(42), { mode: 0o755 });
  assert.deepEqual(await run(["-C", "source", "source"], fs, {}, {}, false), {
    exitCode: 1, stdout: "", stderr: "install: 'source' and 'source' are the same file\n",
  });
});

for (const mismatch of [false, true]) test(`same-entry comparison stops at ${mismatch ? "a mismatch" : "its byte limit"} and closes both readers`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(42, 43), { mode: 0o755 });
  const open = t.mock.method(fs, "open"), release = t.mock.method(fs, "release");
  const read = t.mock.fn(async (...args: Parameters<typeof fs.read>) => {
    const bytes = await fs.read(...args);
    if (mismatch && read.mock.callCount() === 1) return Uint8Array.of(0);
    return bytes.subarray(0, 1);
  });
  const host = { ...fs, read, async lookup(...args: Parameters<typeof fs.lookup>) {
    const entry = await fs.lookup(...args);
    return { ...entry, attr: { ...entry.attr, size: 0n } };
  }, async getattr(...args: Parameters<typeof fs.getattr>) {
    return { ...await fs.getattr(...args), size: 0n };
  } };
  delete host.openReadRange;
  delete host.openSnapshot;
  assert.deepEqual(await run(["-C", "source", "source"], host, { limits: { maxFileBytes: 1 } }), {
    exitCode: 1, stdout: "", stderr: mismatch
      ? "install: 'source' and 'source' are the same file\n"
      : "install: cannot create regular file 'source': File too large\n",
  });
  assert.equal(open.mock.callCount(), 2);
  assert.equal(release.mock.callCount(), 2);
  assert.equal(read.mock.callCount(), mismatch ? 2 : 3);
  assert.deepEqual(await readFuseFile(fs, "/source"), Uint8Array.of(42, 43));
});
