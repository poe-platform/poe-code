import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { parseOptions } from "./options.js";
import { DecodedBudget } from "./stream.js";

const payload = Buffer.from("hello\n");
const seconds = 1234567890;
const mtimeNs = BigInt(seconds) * 1000000000n;
// RFC 1952 header and recorded gzip -n body for "hello\n".
function member(name: string, mtime = seconds): Buffer {
  const header = Buffer.from("1f8b0808000000000003", "hex");
  header.writeUInt32LE(mtime, 4);
  return Buffer.concat([header, Buffer.from(name), Buffer.from([0]), Buffer.from("cb48cdc9c9e7020020303a3606000000", "hex")]);
}

async function run(fs: FuseFileSystem, args: string[], stdin = "") {
  const stdout: Uint8Array[] = [];
  const context: CommandContext = {
    command: "gzip", args, cwd: "/", env: {}, fs, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } }, signal: new AbortController().signal,
  };
  const options = parseOptions("gzip", args);
  const plans = await planOperands(context, options);
  try { for (const plan of plans) assert.equal(await runOperand(context, plan, options, new DecodedBudget()), false); }
  finally { await Promise.all(plans.map(plan => plan.release())); }
  return Buffer.concat(stdout);
}

test("named compression saves basename and second-resolution mtime by default, including stdout", async () => {
  for (const flags of [[], ["-N"], ["--name"], ["-nN"], ["-c"]]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/original.txt", payload);
    await setattrFusePath(fs, "/dir/original.txt", { mode: 0o640, atimeNs: 1000000000n, mtimeNs: mtimeNs + 123n });
    const stdout = await run(fs, [...flags, "-k", "/dir/original.txt"]);
    const attr = flags.includes("-c") ? undefined : await statFusePath(fs, "/dir/original.txt.gz");
    const bytes = flags.includes("-c") ? stdout : Buffer.from(await readFuseFile(fs, "/dir/original.txt.gz"));
    assert.equal(bytes[3], 8);
    assert.equal(bytes.readUInt32LE(4), seconds);
    assert.equal(bytes.subarray(10, bytes.indexOf(0, 10)).toString(), "original.txt");
    assert.deepEqual(gunzipSync(bytes), payload);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dir/original.txt")), payload);
    if (attr) {
      assert.equal(attr.mtimeNs, mtimeNs + 123n);
      assert.equal(attr.atimeNs, 1000000000n);
      assert.equal(attr.mode! & 0o777, 0o640);
    }
  }
});

test("no-name and stdin retain zero timestamp and no filename", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/original", payload);
  await setattrFusePath(fs, "/original", { mtimeNs });
  for (const flags of [["-n"], ["--no-name"], ["-Nn"]]) {
    const bytes = await run(fs, [...flags, "-c", "/original"]);
    assert.equal(bytes[3], 0);
    assert.equal(bytes.readUInt32LE(4), 0);
    assert.deepEqual(gunzipSync(bytes), payload);
  }
  const bytes = await run(fs, ["-N"], "hello\n");
  assert.equal(bytes[3], 0);
  assert.equal(bytes.readUInt32LE(4), 0);
  assert.deepEqual(gunzipSync(bytes), payload);
});

test("name restores first member name and timestamp; default and no-name use archive metadata", async () => {
  for (const flags of [[], ["-n"], ["-N"], ["--name"]]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/renamed.gz", Buffer.concat([member("original.txt"), member("second.txt", 42)]));
    await setattrFusePath(fs, "/renamed.gz", { mtimeNs: 7000000000n });
    await run(fs, ["-d", ...flags, "/renamed.gz"]);
    const restored = flags.includes("-N") || flags.includes("--name");
    const path = restored ? "/original.txt" : "/renamed";
    assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.concat([payload, payload]));
    assert.equal((await statFusePath(fs, path)).mtimeNs, restored ? mtimeNs : 7000000000n);
    await assert.rejects(statFusePath(fs, "/renamed.gz"), { code: "ENOENT" });
  }
});

test("restored names stay beside the archive and respect existing destinations", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/renamed.gz", member("../../original.txt"));
  await writeFuseFile(fs, "/dir/original.txt", Buffer.from("existing"));
  await assert.rejects(run(fs, ["-dN", "/dir/renamed.gz"]), { code: "EEXIST" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/dir/original.txt")).toString(), "existing");
  await run(fs, ["-dfN", "/dir/renamed.gz"]);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dir/original.txt")), payload);
  await assert.rejects(statFusePath(fs, "/original.txt"), { code: "ENOENT" });
});

test("empty header names and zero timestamps fall back to the archive metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/renamed.gz", member("", 0));
  await setattrFusePath(fs, "/renamed.gz", { mtimeNs: 7000000000n });
  await run(fs, ["-dN", "/renamed.gz"]);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/renamed")), payload);
  assert.equal((await statFusePath(fs, "/renamed")).mtimeNs, 7000000000n);
});

test("bad trailers never publish restored names or remove inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = member("original.txt");
  bytes[bytes.length - 8]! ^= 1;
  await writeFuseFile(fs, "/renamed.gz", bytes);
  await assert.rejects(run(fs, ["-dN", "/renamed.gz"]));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/renamed.gz")), bytes);
  await assert.rejects(statFusePath(fs, "/original.txt"), { code: "ENOENT" });
});

test("unsafe or oversized restored names fail before publication", async () => {
  for (const name of [".", "..", "../..", "x".repeat(256)]) {
    const fs = createMemoryFuseFileSystem();
    const bytes = member(name);
    await writeFuseFile(fs, "/archive.gz", bytes);
    await assert.rejects(run(fs, ["-dN", "/archive.gz"]));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/archive.gz")), bytes);
    // Names are ignored for normal streaming decompression.
    assert.deepEqual(await run(fs, ["-dc", "/archive.gz"]), payload);
  }
});

test("restoring two operands to the same name fails before either source is removed", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = member("same");
  await writeFuseFile(fs, "/a.gz", bytes);
  await writeFuseFile(fs, "/b.gz", bytes);
  await assert.rejects(run(fs, ["-dN", "/a.gz", "/b.gz"]), { code: "EINVAL" });
  for (const name of ["/a.gz", "/b.gz"]) assert.deepEqual(Buffer.from(await readFuseFile(fs, name)), bytes);
  await assert.rejects(statFusePath(fs, "/same"), { code: "ENOENT" });
});

test("timestamps outside the RFC 1952 unsigned range are not wrapped", async () => {
  for (const timestamp of [-1000000000n, 0x100000000n * 1000000000n, 0xffffffffn * 1000000000n]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/original", payload);
    await setattrFusePath(fs, "/original", { mtimeNs: timestamp });
    const bytes = await run(fs, ["-c", "/original"]);
    assert.equal(bytes.readUInt32LE(4), timestamp === 0xffffffffn * 1000000000n ? 0xffffffff : 0);
  }
});
