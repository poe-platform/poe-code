import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run, seed } from "./test-helpers.js";

for (const matching of [true, false]) {
  test(`compare without caller identity copies safely (matching bytes: ${matching})`, async () => {
    const fs = await seed();
    const source = await readFuseFile(fs, "/source");
    await writeFuseFile(fs, "/target", matching ? source : new Uint8Array(source.length), { mode: 0o755 });
    const before = await statFusePath(fs, "/target");

    assert.deepEqual(await run(["-Cv", "source", "target"], fs, {}, {}, false), {
      exitCode: 0, stdout: "removed 'target'\n'source' -> 'target'\n", stderr: "",
    });
    assert.deepEqual(await readFuseFile(fs, "/target"), source);
    const after = await statFusePath(fs, "/target");
    assert.notEqual(after.ino, before.ino);
    assert.equal(after.mode! & 0o7777, 0o755);
  });
}

test("compare with known matching ownership preserves the destination", async () => {
  const fs = await seed();
  const source = await readFuseFile(fs, "/source");
  await writeFuseFile(fs, "/target", source, { mode: 0o755 });
  const before = await statFusePath(fs, "/target");

  assert.deepEqual(await run(["-Cv", "source", "target"], fs, { identity: { uid: 0, gid: 0 } }, {}, false), {
    exitCode: 0, stdout: "", stderr: "",
  });
  const after = await statFusePath(fs, "/target");
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.deepEqual(await readFuseFile(fs, "/target"), source);
});

for (const missing of ["uid", "gid"] as const) {
  test(`compare copies when destination ${missing} is unavailable`, async () => {
    const fs = await seed();
    const source = await readFuseFile(fs, "/source");
    await writeFuseFile(fs, "/target", source, { mode: 0o755 });
    const before = await statFusePath(fs, "/target");
    const host = { ...fs, async lookup(...args: Parameters<typeof fs.lookup>) {
      const entry = await fs.lookup(...args);
      const attr = { ...entry.attr };
      delete attr[missing];
      return { ...entry, attr };
    } };

    assert.deepEqual(await run(["-Cv", "source", "target"], host, { identity: { uid: 0, gid: 0 } }, {}, false), {
      exitCode: 0, stdout: "removed 'target'\n'source' -> 'target'\n", stderr: "",
    });
    assert.notEqual((await statFusePath(fs, "/target")).ino, before.ino);
    assert.deepEqual(await readFuseFile(fs, "/target"), source);
  });
}
