import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { openRealFuseFileSystem } from "../../src/fs/real/index.ts";
import { openFuseFile, readFuseFile, readFuseDirectory, statFusePath, writeFuseFile } from "../../src/fs/fuse-runtime.ts";
import { mkdirFusePath } from "../../src/fs/fuse-path-mutations.ts";

// Native same-device rename replaces a directory entry without changing its
// hardlinked peers. Conditional publication remains unsupported on the host.
const bytes = value => new TextEncoder().encode(value);
for (const mode of [0o644, 0o444]) {
  test(`native rename preserves hardlinked peers like mv -f, mode=${mode.toString(8)}`, async context => {
    let directory, reader, fs;
    context.after(async () => {
      try { await reader?.release(); }
      finally {
        try { await fs?.destroy(); }
        finally { if (directory !== undefined) await rm(directory, { recursive: true, force: true }); }
      }
    });
    const scratch = resolve("out/fuse-real-tests");
    await mkdir(scratch, { recursive: true });
    directory = await mkdtemp(join(scratch, "hardlinks-"));
    const oracle = join(directory, "oracle");
    await mkdir(oracle);
    await writeFile(join(oracle, "source"), new Uint8Array([1, 2, 3]));
    await writeFile(join(oracle, "output"), new Uint8Array([7, 8, 9]));
    await chmod(join(oracle, "output"), mode);
    await link(join(oracle, "output"), join(oracle, "peer"));
    const original = await lstat(join(oracle, "output"));
    assert.equal(original.nlink, 2);
    const result = await promisify(execFile)("/bin/mv", ["-f", join(oracle, "source"), join(oracle, "output")],
      { signal: context.signal, timeout: 10000, maxBuffer: 4096 });
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(new Uint8Array(await readFile(join(oracle, "output"))), new Uint8Array([1, 2, 3]));
    assert.deepEqual(new Uint8Array(await readFile(join(oracle, "peer"))), new Uint8Array([7, 8, 9]));
    assert.equal((await lstat(join(oracle, "peer"))).ino, original.ino);
    assert.equal((await lstat(join(oracle, "peer"))).nlink, 1);
    assert.equal((await lstat(join(oracle, "output"))).nlink, 1);

    fs = await openRealFuseFileSystem(directory);
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/output", new Uint8Array([7, 8, 9]));
    const parent = await fs.lookup(fs.root, bytes("work"));
    reader = await openFuseFile(fs, "/work/output", { flag: "r" });
    await fs.setattr(reader.ino, { mode });
    const linked = await fs.link(reader.ino, parent.ino, bytes("peer"));
    await fs.forget(linked.ino, 1);
    const destination = await fs.getattr(reader.ino, reader.fh);
    assert.equal(destination.nlink, 2n);
    assert.equal(destination.atomicPublication, false);
    assert.equal(fs.publish, undefined);
    await writeFuseFile(fs, "/work/source", new Uint8Array([1, 2, 3]));
    const staged = await statFusePath(fs, "/work/source");
    await fs.rename(parent.ino, bytes("source"), parent.ino, bytes("output"));
    await fs.forget(parent.ino, 1);
    assert.deepEqual(await readFuseFile(fs, "/work/output"), new Uint8Array([1, 2, 3]));
    assert.deepEqual(await readFuseFile(fs, "/work/peer"), new Uint8Array([7, 8, 9]));
    assert.deepEqual(await fs.read(reader.ino, reader.fh, 0n, 3), new Uint8Array([7, 8, 9]));
    const output = await statFusePath(fs, "/work/output"), peer = await statFusePath(fs, "/work/peer");
    assert.equal(output.ino, staged.ino);
    assert.equal(output.nlink, 1n);
    assert.equal(peer.ino, destination.ino);
    assert.equal(peer.nlink, 1n);
    assert.equal(peer.mode & 0o777, mode);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["output", "peer"]);
  });
}
