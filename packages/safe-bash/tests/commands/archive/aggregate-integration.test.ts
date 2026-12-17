import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { archiveCommands } from "../../../src/index.js";
import { archive, fixture, member, record } from "./helpers.js";

test("aggregate default tar runs, rejects accidental reinstallation, and receives archive limits", async () => {
  const bytes = archive(member("first"), member("second"));
  const { shell } = await fixture();
  try {
    const initial = await shell.exec("tar tf -", { stdin: bytes });
    assert.equal(initial.exitCode, 0, initial.stderr);
    assert.equal(initial.stdout, "first\nsecond\n");
    const registered = shell.commands.get("tar");
    assert.ok(registered);
    shell.use(archiveCommands());
    await assert.rejects(shell.exec("tar tf -", { stdin: bytes }), /Command already registered: tar/u);
    assert.equal(shell.commands.get("tar"), registered);
  } finally { await shell.dispose(); }

  const configured = await fixture({ limits: { maxMembers: 1 } });
  try {
    const result = await configured.shell.exec("tar tf -", { stdin: bytes });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /member.*limit|limit.*member/iu);
  } finally { await configured.shell.dispose(); }
});


test("published tar selects sparse members past special entries and creates GNU/V7 archives", async () => {
  const metadata = Buffer.concat([
    record("GNU.sparse.size", "12"), record("GNU.sparse.numblocks", "2"), record("GNU.sparse.map", "2,2,8,1"),
  ]);
  const bytes = archive(member("pipe", new Uint8Array(), "6"), member("PaxHeader", metadata, "x"), member("sparse", Buffer.from("abc")), member("regular", Buffer.from("neighbor\n")));
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/input.tar", bytes);
    const list = await shell.exec("tar tf input.tar");
    assert.equal(list.exitCode, 0, list.stderr);
    assert.equal(list.stderr, "");
    assert.equal(list.stdout, "pipe\nsparse\nregular\n");
    const restored = await shell.exec("tar xOf input.tar sparse > restored");
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stderr, "");
    assert.equal(restored.stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/restored")), Buffer.from([0, 0, 97, 98, 0, 0, 0, 0, 99, 0, 0, 0]));
    const neighbor = await shell.exec("tar xOf input.tar regular");
    assert.equal(neighbor.exitCode, 0, neighbor.stderr);
    assert.equal(neighbor.stderr, "");
    assert.equal(neighbor.stdout, "neighbor\n");
    for (const format of ["gnu", "v7"]) {
      const created = await shell.exec(`tar cf ${format}.tar --format=${format} restored`);
      assert.equal(created.exitCode, 0, created.stderr);
      const listed = await shell.exec(`tar tf ${format}.tar`);
      assert.equal(listed.exitCode, 0, listed.stderr);
      assert.equal(listed.stderr, "");
      assert.equal(listed.stdout, "restored\n");
    }
  } finally { await shell.dispose(); }
});

test("aggregate tar creates UTF-8 USTAR names and reads complete archives without end blocks", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/café", Buffer.from("neighbor"));
    const created = await shell.exec("tar cf archive --format=ustar café");
    assert.equal(created.exitCode, 0, created.stderr);
    const bytes = await readFuseFile(fs, "/work/archive");
    const listed = await shell.exec("tar tf -", { stdin: bytes.subarray(0, 1024) });
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout, "café\n");
    assert.equal(listed.stderr, "");
    const extracted = await shell.exec("tar xOf -", { stdin: bytes.subarray(0, 1024) });
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stdout, "neighbor");
    assert.equal(extracted.stderr, "");
  } finally { await shell.dispose(); }
});
