import { mkdirFusePath, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { bytes, command, effects, payload, previous, provider, unchanged } from "./helpers.js";

for (const existing of [false, true]) test(`mv: failed native publication preserves source and destination, existing=${existing}`, async () => {
  const { base, fs } = await provider({ target: existing });
  let publications = 0;
  fs.publish = async (_parent, _name, source) => {
    publications++;
    const chunks: Uint8Array[] = [];
    for await (const chunk of source) chunks.push(chunk.slice());
    assert.deepEqual(Buffer.concat(chunks), payload);
    throw new FsError("EIO", { message: "publication failed" });
  };
  const result = await command("mv", ["/source", "/target"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EIO.*publication failed/u);
  assert.equal(publications, 1);
  assert.deepEqual(await bytes(base, "/source"), payload);
  assert.deepEqual(await bytes(base, "/target"), existing ? previous : null);
});

for (const phase of ["read", "publish", "metadata", "remove"] as const) test(`mv: cancellation at native ${phase} preserves source`, async () => {
  const { base, fs } = await provider({ target: false });
  const controller = new AbortController(), reason = new FsError("EACCES", { message: "caller canceled" });
  const read = fs.read, publish = fs.publish!, setattr = fs.setattr!;
  let reached = false;
  fs.read = async (...args) => {
    const data = await read(...args);
    if (phase === "read") { reached = true; controller.abort(reason); }
    return data;
  };
  fs.publish = async (...args) => {
    const entry = await publish(...args);
    if (phase === "publish") { reached = true; controller.abort(reason); }
    return entry;
  };
  fs.setattr = async (...args) => {
    const attr = await setattr(...args);
    if (phase === "metadata") { reached = true; controller.abort(reason); }
    return attr;
  };
  fs.unlink = async () => {
    assert.equal(phase, "remove");
    reached = true; controller.abort(reason); controller.signal.throwIfAborted();
  };
  await assert.rejects(command("mv", ["/source", "/target"], fs, controller.signal), error => error === reason);
  assert.equal(reached, true);
  assert.deepEqual(await bytes(base, "/source"), payload);
  assert.deepEqual(await bytes(base, "/target"), phase === "read" ? null : payload);
});

for (const existing of [false, true]) test(`mv: native destination revision rejects a publication race, existing=${existing}`, async () => {
  const { base, fs } = await provider({ target: existing });
  const publish = fs.publish!;
  fs.publish = async (...args) => {
    await writeFuseFile(base, "/target", previous);
    return publish(...args);
  };
  const result = await command("mv", ["/source", "/target"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EAGAIN|EEXIST/u);
  await unchanged(base);
});

test("mv: conditional removal rejects source replacement after publication", async () => {
  const { base, fs } = await provider({ target: false });
  const unlink = fs.unlink!;
  fs.unlink = async (...args) => {
    await writeFuseFile(base, "/source", previous);
    return unlink(...args);
  };
  const result = await command("mv", ["/source", "/target"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EAGAIN/u);
  assert.deepEqual(await bytes(base, "/source"), previous);
  assert.deepEqual(await bytes(base, "/target"), payload);
});

test("mv: all directory publications precede cleanup", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/source");
  await writeFuseFile(base, "/source/first", payload);
  await writeFuseFile(base, "/source/second", previous);
  const fs = base, publish = fs.publish!;
  let publications = 0, removals = 0;
  fs.rename = async () => { throw new FsError("EXDEV"); };
  fs.publish = async (...args) => {
    assert.deepEqual(await bytes(base, "/source/first"), payload);
    assert.deepEqual(await bytes(base, "/source/second"), previous);
    if (++publications === 2) throw new FsError("ENOSPC");
    return publish(...args);
  };
  fs.unlink = async () => { removals++; };
  fs.removeTree = async () => { removals++; };
  const result = await command("mv", ["/source", "/target"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOSPC/u);
  assert.equal(publications, 2); assert.equal(removals, 0);
  assert.deepEqual(await bytes(base, "/source/first"), payload);
  assert.deepEqual(await bytes(base, "/source/second"), previous);
});

for (const unknown of [false, true]) test(`cp -P: native symlink identity controls replacement, unknown=${unknown}`, async () => {
  const { base, fs, events } = await provider({ comparison: unknown ? "unknown" : "actual" });
  await symlinkFusePath(base, "source", "/source-link");
  await symlinkFusePath(base, "target", "/target-link");
  const result = await command("cp", ["-P", "/source-link", "/target-link"], fs);
  assert.equal(result.exitCode, unknown ? 1 : 0, result.stderr);
  if (unknown) { assert.match(result.stderr, /ENOTSUP/u); assert.deepEqual(effects(events), []); }
  assert.equal(await readlinkFusePath(base, "/target-link"), unknown ? "target" : "source");
  await unchanged(base);
});

test("cp -P: native readlink failure precedes destination removal", async () => {
  const { base, fs, events } = await provider();
  await symlinkFusePath(base, "source", "/source-link");
  await symlinkFusePath(base, "target", "/target-link");
  fs.readlink = async () => { throw new FsError("EIO", { syscall: "readlink" }); };
  const result = await command("cp", ["-P", "/source-link", "/target-link"], fs);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /EIO.*readlink/u);
  assert.deepEqual(effects(events), []);
  assert.equal(await readlinkFusePath(base, "/target-link"), "target");
});

test("cp -P: raced missing symlink destination is not overwritten", async () => {
  const { base, fs } = await provider();
  await symlinkFusePath(base, "source", "/soft");
  const symlink = fs.symlink!;
  fs.symlink = async (...args) => { await writeFuseFile(base, "/new", previous); return symlink(...args); };
  const result = await command("cp", ["-P", "/soft", "/new"], fs);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /EEXIST/u);
  assert.deepEqual(await bytes(base, "/new"), previous);
  assert.equal(await readlinkFusePath(base, "/soft"), "source");
});

test("mv -n: native alias remains an intentional successful skip", async () => {
  const { base, fs, events } = await provider({ alias: true });
  const result = await command("mv", ["-n", "/source", "/target"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(events, []);
  assert.deepEqual(await bytes(base, "/source"), payload);
  assert.deepEqual(await bytes(base, "/target"), payload);
});
