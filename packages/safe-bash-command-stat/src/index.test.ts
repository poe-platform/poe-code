import { statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createStatCommand, createStatCommands, statCommands } from "./index.js";
test("stat exports its command and plugin", () => {
  assert.equal(createStatCommand().name, "stat");
  assert.equal(createStatCommands().length, 1);
  assert.equal(statCommands().name, "stat-commands");
});

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";

async function run(args: string[], fs: FuseFileSystem = createMemoryFuseFileSystem(), env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createStatCommand().execute({
    command: "stat", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU stat emits an unpadded placeholder for unknown conversions.
for (const [format, expected] of [
  ["%Q", "?"], ["%_", "?"], ["%5Q", "?"], ["%.0Q", "?"], ["%#8.2_", "?"], ["%!", "?"],
  ["%*", "?"], ["%.*", "?"], ["%..", "?"], ["%1*", "?"], ["%.2*", "?"], ["%08.3*", "?"],
  ["L%*R", "L?R"], ["%1.2.3s", "?3s"], ["%1.2+s", "?s"], ["%1.2-s", "?s"], ["%1.2#s", "?s"],
] as const) test(`GNU stat unknown conversion ${format}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/file", new TextEncoder().encode("abc"));
  assert.deepEqual(await run([`--printf=${format}`, "/file"], fs), { exitCode: 0, stdout: expected, stderr: "" });
  assert.deepEqual(await run(["-c", `${format}|%s|%%`, "/file"], fs), { exitCode: 0, stdout: `${expected}|3|%\n`, stderr: "" });
  assert.deepEqual(await run(["--file-system", `--printf=${format}`, "/file"], fs), { exitCode: 0, stdout: expected, stderr: "" });
  assert.deepEqual(await run(["--file-system", "-c", format, "/file"], fs), { exitCode: 0, stdout: `${expected}\n`, stderr: "" });
});


test("stat only requires mode for permission fields", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"), { mode: 0o640 });
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    const attr = { ...entry.attr };
    delete attr.mode;
    return { ...entry, attr };
  } };
  const stat = await statFusePath(memory, "/file", { followFinal: false });
  for (const args of [["-c", "%s"], ["-f", "%z"]]) {
    assert.deepEqual(await run([...args, "/file"], fs), { exitCode: 0, stdout: "5\n", stderr: "" });
  }
  assert.deepEqual(await run(["-c", "%i %u %g %h %B", "/file"], fs), {
    exitCode: 0, stdout: `${stat.ino} ${stat.uid} ${stat.gid} ${stat.nlink} 512\n`, stderr: "",
  });
  for (const code of ["a", "A", "f"]) {
    const result = await run(["-c", `%${code}`, "/file"], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENOTSUP/);
  }
  assert.deepEqual(await run(["-c", "%a %s", "/file"], memory), { exitCode: 0, stdout: "640 5\n", stderr: "" });
  assert.deepEqual(await statFusePath(memory, "/file", { followFinal: false }), stat);
  await memory.destroy();
});

test("BSD stat renders metadata without changing GNU formats", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"), { mode: 0o640 });
  const stat = await statFusePath(fs, "/file", { followFinal: false });
  const format = "%z %N %m %a %c %B %Lp %Sp %u %Su %g %Sg %i %l %HT %%";
  const expected = `5 /file ${stat.mtimeNs! / 1_000_000_000n} ${stat.atimeNs! / 1_000_000_000n} ${stat.ctimeNs! / 1_000_000_000n} ${stat.birthtimeNs! / 1_000_000_000n} 640 -rw-r----- 0 root 0 root ${stat.ino} ${stat.nlink} Regular File %\n`;
  assert.deepEqual(await run(["-f", format, "/file"], fs), { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal((await run(["-c", "%s %n", "/file"], fs)).stdout, "5 /file\n");
  for (const option of ["--format=%T", "--printf=%T", "-c%T"]) {
    assert.equal((await run(["-f", option, "/file"], fs)).stdout, option.startsWith("--printf") ? "memory" : "memory\n");
  }
  assert.equal((await run(["-f", "/file"], fs)).stdout, (await run(["--file-system", "/file"], fs)).stdout);
});

test("BSD stat exposes raw symlink targets and obeys dereference", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
  await symlinkFusePath(fs, "file", "/link");
  assert.equal((await run(["-f", "%N %Y %HT", "/link"], fs)).stdout, "/link file Symbolic Link\n");
  assert.equal((await run(["-L", "-f", "%z %Y %HT", "/link"], fs)).stdout, "5  Regular File\n");
});


test("GNU stat supports epoch precision, block units, virtual identities and mount root", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
  const core = fs;
  const supplied = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args);
    return { ...entry, attr: { ...entry.attr, atimeNs: -1_000_000n, mtimeNs: 1_700_000_000_123_456_000n, ctimeNs: 1_234_000_000n, birthtimeNs: 0n } };
  } };
  for (const [format, expected] of [
    ["%.9X|%.X|%.9Y|%.Y|%.9Z|%.Z|%.9W|%.W|%.12Y", "-0.001000000|-0.001000000|1700000000.123456000|1700000000.123456000|1.234000000|1.234000000|0.000000000|0.000000000|1700000000.123456000000"],
    ["%B|%U:%G|%m", "512|root:root|/"],
    [String.raw`\"%s\"`, '"5"'],
  ]) {
    const args = ["--printf", format!, "/file"];
    assert.deepEqual(await run(args, supplied), { exitCode: 0, stdout: expected, stderr: "" });
  }
  for (const format of ["%.Y", "%.9Y"]) {
    assert.deepEqual(await run(["-c", format, "/file"], supplied), { exitCode: 0, stdout: "1700000000.123456000\n", stderr: "" });
  }
});

for (const sign of [1n, -1n]) for (const offset of [0n, 1n, 1_000_000n]) test(`stat validates the exact human timestamp boundary ${sign}:${offset}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array());
  const core = memory;
  const fs: FuseFileSystem = { ...core, async lookup(...args) {
    const entry = await core.lookup(...args);
    return { ...entry, attr: { ...entry.attr, mtimeNs: sign * (8_640_000_000_000_000_000_000n + offset) } };
  } };
  const result = await run(["--printf=prefix%y", "/file"], fs);
  assert.equal(result.exitCode, offset ? 1 : 0, result.stderr);
  if (offset) { assert.equal(result.stdout, ""); assert.match(result.stderr, /EIO/); }
  else assert.ok(result.stdout.startsWith(sign === 1n ? "prefix+275760-09-13" : "prefix-271821-04-20"));
  await core.destroy();
});

// GNU stat(1): %W is seconds since Epoch, or 0 if birth time is unknown;
// %w is a human-readable birth time, or "-" if unknown.
for (const birthtimeNs of [undefined, 0n, 1_234_000_000n]) test(`stat renders birth time ${birthtimeNs}`, async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
    const before = await statFusePath(memory, "/file");
    const fs: FuseFileSystem = { ...memory, async lookup(...args) {
      const entry = await memory.lookup(...args);
      const attr = { ...entry.attr };
      if (birthtimeNs === undefined) delete attr.birthtimeNs;
      else attr.birthtimeNs = birthtimeNs;
      return { ...entry, attr };
    } };
    const human = birthtimeNs === undefined ? "-" : birthtimeNs === 0n
      ? "1970-01-01 00:00:00.000000000 +0000" : "1970-01-01 00:00:01.234000000 +0000";
    const seconds = birthtimeNs ? "1" : "0";
    const precise = birthtimeNs ? "1.234000000" : "0.000000000";
    assert.deepEqual(await run(["-c", "%W|%.9W|%w|%s", "/file"], fs), {
      exitCode: 0, stdout: `${seconds}|${precise}|${human}|5\n`, stderr: "",
    });
    assert.deepEqual(await statFusePath(memory, "/file"), before);
  } finally { await memory.destroy(); }
});

test("terse stat uses zero for unknown birth time and keeps other unknown fields", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
    const before = await statFusePath(memory, "/file");
    const fs: FuseFileSystem = { ...memory, async lookup(...args) {
      const entry = await memory.lookup(...args);
      const attr = { ...entry.attr };
      delete attr.birthtimeNs;
      delete attr.atimeNs;
      delete attr.ioBlockSize;
      return { ...entry, attr };
    } };
    const result = await run(["-t", "/file"], fs);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.trimEnd().split(" ").slice(-5), [
      "?", String(before.mtimeNs! / 1_000_000_000n), String(before.ctimeNs! / 1_000_000_000n), "0", "?",
    ]);
    const missingAccess = await run(["-c", "%X", "/file"], fs);
    assert.equal(missingAccess.exitCode, 1);
    assert.equal(missingAccess.stdout, "");
    assert.match(missingAccess.stderr, /ENOTSUP/);
    assert.deepEqual(await statFusePath(memory, "/file"), before);
  } finally { await memory.destroy(); }
});

// GNU %F and BSD %HT names for the file types in the SafeFS contract.
for (const [type, gnu, bsd] of [
  ["fifo", "fifo", "Fifo"],
  ["socket", "socket", "Socket"],
  ["character", "character special file", "Character Device"],
  ["directory", "directory", "Directory"],
  ["symlink", "symbolic link", "Symbolic Link"],
  ["file", "regular file", "Regular File"],
] as const) test(`stat describes ${type} metadata in GNU and BSD formats`, async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
    const before = await statFusePath(memory, "/file");
    for (const size of [0n, 5n]) {
      const fs: FuseFileSystem = { ...memory, async lookup(...args) {
        const entry = await memory.lookup(...args);
        return { ...entry, attr: { ...entry.attr, type, size } };
      } };
      assert.deepEqual([
        await run(["-c", "%F", "/file"], fs),
        await run(["-f", "%HT", "/file"], fs),
      ], [
        { exitCode: 0, stdout: `${type === "file" && size === 0n ? "regular empty file" : gnu}\n`, stderr: "" },
        { exitCode: 0, stdout: `${bsd}\n`, stderr: "" },
      ]);
    }
    assert.deepEqual(await statFusePath(memory, "/file"), before);
  } finally { await memory.destroy(); }
});

// Recorded from the macOS 15 stat(1) format contract; no host commands in tests.
test("BSD literal formats, newline suppression and quiet missing operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
  assert.deepEqual(await run(["-f", "literal", "/file"], fs), { exitCode: 0, stdout: "literal\n", stderr: "" });
  assert.deepEqual(await run(["-nq", "-f", "%@:%N%n%t%z", "/missing", "/file"], fs), { exitCode: 1, stdout: "2:/file\n\t5", stderr: "" });
  assert.deepEqual(await run(["-q", "-f", "%Q", "/file"], fs).then(value => ({ ...value, stderr: value.stderr.includes("unsupported") })), { exitCode: 1, stdout: "", stderr: true });
});

test("BSD output types and permission subfields", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"), { mode: 0o640 });
  assert.deepEqual(await run(["-f", "%Op|%Hp|%Mp|%Lp|%SHp|%SMp|%SLp|%#Xz|%04Dz|%.3Uz|%R|%T", "/file"], fs), {
    exitCode: 0, stdout: "100640|10|0|640|rw-|r--|---|0x5|0005|005|/file|\n", stderr: "",
  });
  await symlinkFusePath(fs, "file", "/link");
  assert.deepEqual(await run(["-f", "%HT%SY|%LT", "/link"], fs), { exitCode: 0, stdout: "Symbolic Link -> file|@\n", stderr: "" });
});

test("BSD timestamps use time formats and fractional output without altering GNU terse", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array());
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    return { ...entry, attr: { ...entry.attr, mtimeNs: 1_700_000_000_123_456_000n } };
  } };
  for (const args of [["-t", "%Y-%m-%d %T", "-f", "%Sm|%.6Fm"], ["-f", "%Sm|%.6Fm", "-t", "%Y-%m-%d %T"]]) {
    assert.deepEqual(await run([...args, "/file"], fs, { TZ: "UTC" }), { exitCode: 0, stdout: "2023-11-14 22:13:20|1700000000.123456\n", stderr: "" });
  }
  assert.deepEqual(await run(["-f", "%Sm", "/file", "-t", "%F"], fs), { exitCode: 0, stdout: "2023-11-14\n", stderr: "" });
  assert.deepEqual(await run(["/file", "-f", "literal"], fs), { exitCode: 0, stdout: "literal\n", stderr: "" });
  assert.equal((await run(["-t", "/file"], fs)).stdout, (await run(["--terse", "/file"], fs)).stdout);
});

test("BSD raw, shell and verbose layouts use provider metadata and preserve file contents", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"), { mode: 0o640 });
  const before = await statFusePath(memory, "/file");
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    return { ...entry, attr: { ...entry.attr, dev: 0x801n, ino: 42n, nlink: 1n, ioBlockSize: 4096n, allocatedBytes: 512n,
      atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n, birthtimeNs: 0n } };
  } };
  assert.deepEqual(await run(["-r", "/file"], fs), { exitCode: 0, stderr: "", stdout: "2049 42 0100640 1 0 0 0 5 0 0 0 0 4096 1 ? /file\n" });
  assert.deepEqual(await run(["-s", "/file"], fs), { exitCode: 0, stderr: "", stdout: "st_dev=2049 st_ino=42 st_mode=0100640 st_nlink=1 st_uid=0 st_gid=0 st_rdev=0 st_size=5 st_atime=0 st_mtime=0 st_ctime=0 st_birthtime=0 st_blksize=4096 st_blocks=1 st_flags=?\n" });
  assert.deepEqual(await run(["-x", "-t", "%F %T", "/file"], fs), { exitCode: 0, stderr: "", stdout:
    '  File: "/file"\n  Size: 5            FileType: Regular File\n  Mode: (0640/-rw-r-----)         Uid: (    0/    root)  Gid: (    0/    root)\nDevice: 8,1   Inode: 42    Links: 1\nAccess: 1970-01-01 00:00:00\nModify: 1970-01-01 00:00:00\nChange: 1970-01-01 00:00:00\n Birth: 1970-01-01 00:00:00\n' });
  assert.deepEqual(await statFusePath(memory, "/file"), before);
});
