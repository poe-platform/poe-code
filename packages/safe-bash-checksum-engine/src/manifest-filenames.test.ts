import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, type FuseFileSystem, FsError } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, evalSyncChecksum } from "./index.js";

const hash = "d41d8cd98f00b204e9800998ecf8427e";
// GNU coreutils 9.7 digest.c treats filename bytes as opaque, including in
// escaped/tagged records. SafeFS owns path limits after manifest parsing.
for (const [label, filename, record, display] of [
  ["raw byte", "bad\xff", `${hash}  bad\xff`, "bad\xff"],
  ["tagged raw byte", "bad\x80", `MD5 (bad\x80) = ${hash}`, "bad\x80"],
  ["escaped raw byte", "bad\xff\n\\", `\\${hash}  bad\xff\\n\\\\`, "\\bad\xff\\n\\\\"],
  ["Unicode", "caf\xc3\xa9", `${hash}  caf\xc3\xa9`, "caf\xc3\xa9"],
  ["long path", "./".repeat(8193) + "f", `${hash}  ${"./".repeat(8193)}f`, "./".repeat(8193) + "f"],
] as const) {
  test(`manifest filenames: ${label}`, async () => {
    const memory = createMemoryFuseFileSystem();
    // Model a byte-capable provider using the UTF-8-only memory provider.
    const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
    const fs: FuseFileSystem = { ...memory,
      lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
      create: (parent, name, options) => memory.create!(parent, key(name), options),
      mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    };
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, new BytePath(Buffer.from(`/work/${filename}`, "latin1")), new Uint8Array());
    // A lossy decoder must never select a replacement-character alias.
    await writeFuseFile(fs, "/work/bad\ufffd", Uint8Array.of(1));
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    const result = await command("md5sum", "md5", Infinity).execute({
      command: "md5sum", args: ["-c", "--strict"], cwd: "/work", env: {}, fs,
      stdin: toByteSource(Buffer.from(record + "\n", "latin1")),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stderr: Buffer.concat(stderr).toString() }, { exitCode: 0, stderr: "" });
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(display + ": OK\n", "latin1"));
    if (label === "raw byte") assert.equal(evalSyncChecksum("md5sum", Buffer.from(record + "\n", "latin1"), ["-c"], () => {
      assert.fail("the text-only fast path must defer byte names to the command");
    }), undefined);
  });
}

test("non-UTF-8 missing names report read failure without aliasing Unicode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bad\ufffd", new Uint8Array());
  const lookup = fs.lookup;
  fs.lookup = (parent, name, options) => {
    if (name.includes(255)) return Promise.reject(new FsError("ENOENT"));
    return lookup(parent, name, options);
  };
  const stdout: Buffer[] = [];
  let stderr = "";
  const result = await command("md5sum", "md5", Infinity).execute({
    command: "md5sum", args: ["-c"], cwd: "/", env: {}, fs,
    stdin: toByteSource(Buffer.from(`${hash}  bad\xff\n`, "latin1")),
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(Buffer.concat(stdout), Buffer.from("bad\xff: FAILED open or read\n", "latin1"));
  assert.equal(stderr, "md5sum: 'bad'$'\\377': No such file or directory\nmd5sum: WARNING: 1 listed file could not be read\n");
});

for (const [label, name, maxInputBytes, maxPathBytes, message] of [
  ["NUL", "f\0", Infinity, Infinity, "no properly formatted checksum lines"],
  ["path limit", "./".repeat(9) + "f", Infinity, 16, "ENAMETOOLONG"],
  ["input limit", "f", 8, Infinity, "EFBIG"],
] as const) {
  test(`manifest filenames preserve ${label} rejection`, async () => {
    const fs: FuseFileSystem = { ...createMemoryFuseFileSystem(), pathLimits: { maxPathBytes } };
    await writeFuseFile(fs, "/f", new Uint8Array());
    let stderr = "";
    const result = await command("md5sum", "md5", maxInputBytes).execute({
      command: "md5sum", args: ["-c"], cwd: "/", env: {}, fs,
      stdin: toByteSource(`${hash}  ${name}\n`),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(message), stderr);
    if (label === "path limit") assert.ok(!stderr.includes("improperly formatted"), stderr);
  });
}
