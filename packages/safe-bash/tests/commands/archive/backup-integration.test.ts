import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { fixture } from "./helpers.js";

test("published tar verifies sparse backups and preserves replaced files through the aggregate shell", async () => {
  const { fs, shell } = await fixture();
  try {
    const payload = Buffer.alloc(32768); payload[0] = 65;
    await writeFuseFile(fs, "/work/data", payload);
    const created = await shell.exec("tar -cSWf backup.tar --newer-mtime=@0 --one-file-system data");
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, "");
    assert.equal(created.stderr, "");
    assert.ok((await readFuseFile(fs, "/work/backup.tar")).length < payload.length);
    await writeFuseFile(fs, "/work/data", Buffer.from("old"));
    await setattrFusePath(fs, "/work/data", { mtimeNs: 1n });
    const restored = await shell.exec("tar -xf backup.tar --keep-newer-files --backup=numbered");
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "");
    assert.equal(restored.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/data")), payload);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/data.~1~")).toString(), "old");
  } finally { await shell.dispose(); }
});
