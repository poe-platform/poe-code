import { linkFusePath, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry, FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { createTruncateCommand, createTruncateCommands, truncateCommands } from "../../../src/commands/truncate/index.js";
import { run, withoutBlockMetadata, wrapped } from "./helpers.js";

test("explicit command factories and collision policy", () => {
  assert.equal(createTruncateCommand().name, "truncate");
  assert.deepEqual(createTruncateCommands().map(command => command.name), ["truncate"]);
  const commands = new CommandRegistry([{ name: "truncate", execute: () => ({ exitCode: 42 }) }]);
  const original = commands.get("truncate");
  const host = { commands, use() {}, registerFileSystem() {} };
  assert.throws(() => truncateCommands().setup(host), /already registered/u);
  assert.equal(commands.get("truncate"), original);
  truncateCommands({ replace: true }).setup(host);
  assert.notEqual(commands.get("truncate"), original);
});

for (const [size, expected] of [["3", 3], ["+3", 8], ["-3", 2], ["-9", 0], ["<3", 3], ["<9", 5], [">3", 5], [">9", 9], ["/3", 3], ["%3", 6], ["/5", 5], ["%5", 5], ["  < \t3", 3], ["0003", 3]] as const) {
  test(`size ${JSON.stringify(size)} preserves prefix and zero-fills`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = Uint8Array.of(255, 0, 128, 65, 10);
    await writeFuseFile(fs, "/file", original);
    assert.deepEqual(await run(["-s", size, "file"], fs), { exitCode: 0, stdout: "", stderr: "" });
    const bytes = new Uint8Array(expected);
    bytes.set(original.subarray(0, expected));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes);
  });
}

for (const [size, expected] of [["K", 1024], ["kB", 1000], ["KiB", 1024], ["2kD", 2000], ["m", 1048576], ["0Q", 0], ["0RiB", 0], ["0YB", 0], ["0Z", 0], ["0EB", 0], ["0t", 0], ["0g", 0]] as const) {
  test(`GNU suffix ${size}`, async () => {
    const fs = createMemoryFuseFileSystem();
    assert.equal((await run(["-s", size, "file"], fs)).exitCode, 0);
    assert.equal((await statFusePath(fs, "/file")).size, BigInt(expected));
  });
}

for (const [args, message] of [
  [[], "you must specify either '--size' or '--reference'"],
  [["-s1"], "missing file operand"],
  [["-s"], "option requires an argument -- 's'"],
  [["--size"], "option '--size' requires an argument"],
  [["--no-create=1"], "option '--no-create' doesn't allow an argument"],
  [["-x"], "invalid option -- 'x'"],
  [["--unknown"], "unrecognized option '--unknown'"],
  [["-rref", "-s1", "file"], "you must specify a relative '--size' with '--reference'"],
  [["-rref", "-o", "file"], "'--io-blocks' was specified but '--size' was not"],
  [["-s/0", "file"], "division by zero"],
  [["-s%0", "file"], "division by zero"],
  [["-s<+2", "file"], "multiple relative modifiers specified"],
  [["-s+2", "-s+3", "file"], "multiple relative modifiers specified"],
] as const) {
  test(`GNU usage error ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`truncate: ${message}\n`), result.stderr);
  });
}

for (const size of ["", "1 ", "1.5", "1B", "b", "1c", "1w", "0x10", "2x3", "+K", "-K", "1kiBz", "1e", "9223372036854775808", "1Q", "-9223372036854775809"]) {
  test(`reject invalid size ${JSON.stringify(size)} before mutations`, async () => {
    const fs = createMemoryFuseFileSystem();
    const result = await run(["-s", size, "file"], fs);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Invalid number"), result.stderr);
    await assert.rejects(statFusePath(fs, "/file"), { code: "ENOENT" });
  });
}

test("option permutation, abbreviations, clusters, dash operand and retained relative mode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array(5));
  assert.equal((await run(["file", "--siz=+2", "-s3"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 8n);
  assert.equal((await run(["-cs2", "file"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 2n);
  assert.equal((await run(["--s=1", "--", "-", "-s8"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/-")).size, 1n);
  assert.equal((await statFusePath(fs, "/-s8")).size, 1n);
});

test("POSIXLY_CORRECT stops options at first operand", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await run(["-s1", "file", "-s2"], fs, {}, { env: { POSIXLY_CORRECT: "" } })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 1n);
  assert.equal((await statFusePath(fs, "/-s2")).size, 1n);
});

test("help/version exit immediately, but earlier parse failures win", async () => {
  assert.match((await run(["--he", "-x"])).stdout, /--io-blocks/u);
  assert.match((await run(["--ver"])).stdout, /truncate.*9\.7/u);
  assert.equal((await run(["-sbad", "--help"])).exitCode, 1);
  assert.equal((await run(["--help=oops"])).exitCode, 1);
});

test("reference sampled once, follows symlink, applies relative size to every operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/ref", new Uint8Array(5));
  await symlinkFusePath(fs, "ref", "/link");
  assert.equal((await run(["-rlink", "-s+2", "ref", "other"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/ref")).size, 7n);
  assert.equal((await statFusePath(fs, "/other")).size, 7n);
  assert.equal((await run(["--ref=link", "third"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/third")).size, 7n);
});

test("missing reference fails before target creation; no-create ignores only ENOENT", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await run(["-rmissing", "file"], fs)).exitCode, 1);
  await assert.rejects(statFusePath(fs, "/file"), { code: "ENOENT" });
  assert.deepEqual(await run(["-cs1", "missing/child", "file"], fs), { exitCode: 0, stdout: "", stderr: "" });
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  assert.equal((await run(["-cs0", "file/child"], fs)).exitCode, 1);
});

test("symlinks, dangling symlinks, hardlinks, metadata and multi-file errors", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3), { mode: 0o640 });
  await setattrFusePath(fs, "/file", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  await linkFusePath(fs, "/file", "/hard");
  await symlinkFusePath(fs, "file", "/link");
  await symlinkFusePath(fs, "new", "/dangling");
  await mkdirFusePath(fs, "/dir");
  const before = await statFusePath(fs, "/file");
  const result = await run(["-s2", "dir", "link", "dangling", "absent/child", "other"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /cannot open 'dir' for writing: Is a directory/u);
  assert.equal((await statFusePath(fs, "/hard")).size, 2n);
  assert.equal((await statFusePath(fs, "/link", {followFinal:false})).type, "symlink");
  assert.equal((await statFusePath(fs, "/new")).size, 2n);
  assert.equal((await statFusePath(fs, "/other")).size, 2n);
  const after = await statFusePath(fs, "/file");
  for (const field of ["ino", "mode", "uid", "gid", "nlink", "atimeNs"] as const) assert.equal(after[field], before[field]);
  assert.ok(after.mtimeNs! > 2_000_000_000n);
  assert.ok(after.ctimeNs! >= before.ctimeNs!);
});

test("missing truncate capability must not fall back to whole-file read/write", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  const unavailable = { ...fs };
  delete unavailable.setattr;
  const result = await run(["-s1", "file", "new"], unavailable);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Operation not supported/u);
  assert.equal((await statFusePath(fs, "/file")).size, 3n);
  await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
});

test("io-blocks uses truthful per-target host block sizes, not reference blocks", async () => {
  const fs = createMemoryFuseFileSystem();
  const native = withoutBlockMetadata(fs);
  await writeFuseFile(fs, "/ref", new Uint8Array(3));
  const seen: string[] = [];
  const result = await run(["-orref", "-s+2", "first", "second"], native, { ioBlockSize(path, _stat, context) {
    assert.equal(context.fs, native);
    seen.push(path);
    return path === "/first" ? 512n : 4096n;
  } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(seen, ["/first", "/second"]);
  assert.equal((await statFusePath(fs, "/first")).size, 1027n);
  assert.equal((await statFusePath(fs, "/second")).size, 8195n);
});

test("missing block-size contract is unsupported, never a guessed success", async () => {
  const fs = createMemoryFuseFileSystem();
  const native = withoutBlockMetadata(fs);
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  assert.match((await run(["-os1", "file"], native)).stderr, /I\/O block size.*Operation not supported/u);
  assert.equal((await statFusePath(fs, "/file")).size, 3n);
});

test("provider errors and aborts preserve meaning; operations receive signal", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const controller = new AbortController();
  const failing = wrapped(fs, { async setattr(_inode, _changes, _handle, options) {
    assert.equal(options?.signal?.aborted, false);
    throw new FsError("ENOSPC");
  } });
  assert.match((await run(["-s2", "file"], failing, {}, { signal: controller.signal })).stderr, /No space left on device/u);
  controller.abort(new Error("cancelled"));
  await assert.rejects(run(["--help"], fs, {}, { signal: controller.signal }), /cancelled/u);
});

test("actual shell opt-in, quoted modifier and binary file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(255, 128, 0));
  const shell = new Shell({ fs: fs }).use(truncateCommands());
  try {
    assert.equal((await shell.exec("truncate -s '%4' file")).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(255, 128, 0, 0));
  } finally { await shell.dispose(); }
});
