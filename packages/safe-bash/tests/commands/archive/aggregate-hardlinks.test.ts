import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { archive, fixture, member } from "./helpers.js";

test("published tar restores forward and existing hardlinks and round trips hardlinked symlinks", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/out/existing", Buffer.from("existing"));
    const bytes = archive(
      member("forward", undefined, "1", "target"),
      member("target", Buffer.from("contents")),
      member("alias", undefined, "1", "existing"),
    );
    const restored = await shell.exec("tar xvf - -C /out", { stdin: bytes });
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "forward\ntarget\nalias\n");
    assert.equal(restored.stderr, "");
    assert.equal((await statFusePath(fs, "/out/forward")).ino, (await statFusePath(fs, "/out/target")).ino);
    assert.equal((await statFusePath(fs, "/out/alias")).ino, (await statFusePath(fs, "/out/existing")).ino);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out/forward")).toString(), "contents");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out/alias")).toString(), "existing");
    await symlinkFusePath(fs, "missing", "/work/first");
    await linkFusePath(fs, "/work/first", "/work/second");
    const roundtrip = await shell.exec("tar cf links.tar first second && tar xf links.tar -C /out");
    assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
    assert.equal(roundtrip.stdout, "");
    assert.equal(roundtrip.stderr, "");
    assert.equal(await readlinkFusePath(fs, "/out/second"), "missing");
    assert.equal((await statFusePath(fs, "/out/first", { followFinal: false })).ino, (await statFusePath(fs, "/out/second", { followFinal: false })).ino);
  } finally { await shell.dispose(); }
});

test("published tar rejects a hardlink outside its extraction root", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/target", Buffer.from("untouched"));
    const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("alias", undefined, "1", "../work/target")) });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("unsafe parent component"), result.stderr);
    await assert.rejects(statFusePath(fs, "/out/alias"));
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), "untouched");
  } finally { await shell.dispose(); }
});
