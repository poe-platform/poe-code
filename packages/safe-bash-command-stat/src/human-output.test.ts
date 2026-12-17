import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type FuseFileSystem, type FuseStat } from "safe-bash-contracts";
import { createStatCommand, type StatCommandsOptions } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], env: Record<string, string> = {}, options: StatCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createStatCommand(options).execute({
    command: "stat", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.4 report layout, with metadata supplied by the virtual filesystem.
test("default GNU report includes allocation, identity, permissions and all timestamps", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
    await symlinkFusePath(memory, "file", "/link");
    const before = await statFusePath(memory, "/file");
    const fs: FuseFileSystem = { ...memory, async lookup(...args) {
      const entry = await memory.lookup(...args);
      const attr = { ...entry.attr, mode: entry.attr.type === "symlink" ? 0o120777 : 0o100640,
        allocatedBytes: 4096n, ioBlockSize: 4096n, dev: 0x103n, ino: 42n, nlink: 2n, uid: 0, gid: 1000,
        atimeNs: 0n, mtimeNs: 1_700_000_000_123_456_789n, ctimeNs: -1n,
      };
      delete attr.birthtimeNs;
      return { ...entry, attr };
    } };
    const report = "  File: file\n"
      + "  Size: 5         \tBlocks: 8          IO Block: 4096   regular file\n"
      + "Device: 1,3\tInode: 42          Links: 2\n"
      + "Access: (0640/-rw-r-----)  Uid: (    0/    root)   Gid: ( 1000/    1000)\n"
      + "Access: 1970-01-01 00:00:00.000000000 +0000\n"
      + "Modify: 2023-11-14 22:13:20.123456789 +0000\n"
      + "Change: 1969-12-31 23:59:59.999999999 +0000\n"
      + " Birth: -\n";
    assert.deepEqual(await run(fs, ["file"], { QUOTING_STYLE: "c" }), { exitCode: 0, stdout: report, stderr: "" });
    const link = await run(fs, ["link"]);
    assert.equal(link.exitCode, 0, link.stderr);
    assert.ok(link.stdout.startsWith("  File: link -> file\n"));
    assert.ok(link.stdout.includes("symbolic link\n"));
    assert.deepEqual(await run(fs, ["-L", "link"]), { exitCode: 0, stdout: report.replace("File: file", "File: link"), stderr: "" });
    const device: FuseFileSystem = { ...fs, async lookup(...args) {
      const entry = await fs.lookup(...args);
      return { ...entry, attr: { ...entry.attr, type: "character", mode: 0o20640, nlink: 123n, rdevMajor: 1n, rdevMinor: 3n } };
    } };
    const character = await run(device, ["file"]);
    assert.equal(character.exitCode, 0, character.stderr);
    assert.ok(character.stdout.includes("Device: 1,3\tInode: 42          Links: 123   Device type: 1,3\n"));
    assert.deepEqual(await run(fs, ["-c", "%s|%a|%U|%G", "file"]), { exitCode: 0, stdout: "5|640|root|1000\n", stderr: "" });
    const limited = await run(fs, ["file"], {}, { limits: { maxOutputBytes: 40 } });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /EFBIG/);
    assert.deepEqual(await statFusePath(memory, "/file"), before);
  } finally { await memory.destroy(); }
});

test("human timestamps honor virtual TZ including seasonal and fractional offsets", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new Uint8Array());
    const fs: FuseFileSystem = { ...memory, async lookup(...args) {
      const entry = await memory.lookup(...args);
      const times: Partial<FuseStat> = { atimeNs: 1_704_067_200_123_456_789n, mtimeNs: 1_719_792_000_000_000_001n,
        ctimeNs: -1n, birthtimeNs: 0n };
      return { ...entry, attr: { ...entry.attr, ...times } };
    } };
    for (const [TZ, winter, summer] of [
      ["America/New_York", "2023-12-31 19:00:00.123456789 -0500", "2024-06-30 20:00:00.000000001 -0400"],
      ["EST5EDT,M3.2.0,M11.1.0", "2023-12-31 19:00:00.123456789 -0500", "2024-06-30 20:00:00.000000001 -0400"],
      ["Asia/Kathmandu", "2024-01-01 05:45:00.123456789 +0545", "2024-07-01 05:45:00.000000001 +0545"],
      ["UTC-2", "2024-01-01 02:00:00.123456789 +0200", "2024-07-01 02:00:00.000000001 +0200"],
      ["", "2024-01-01 00:00:00.123456789 +0000", "2024-07-01 00:00:00.000000001 +0000"],
    ]) {
      assert.deepEqual(await run(fs, ["-c", "%x|%y|%X|%Y", "file"], { TZ: TZ! }), {
        exitCode: 0, stdout: `${winter}|${summer}|1704067200|1719792000\n`, stderr: "",
      });
    }
    assert.deepEqual(await run(fs, ["-c", "%z|%w", "file"], { TZ: "UTC-2" }), {
      exitCode: 0, stdout: "1970-01-01 01:59:59.999999999 +0200|1970-01-01 02:00:00.000000000 +0200\n", stderr: "",
    });
  } finally { await memory.destroy(); }
});

test("default reports keep unavailable provider metadata unknown without inventing values", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
    const ordinary = await run(memory, ["file"]);
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    const fs: FuseFileSystem = { ...memory, async lookup(...args) {
      const entry = await memory.lookup(...args);
      const attr = { ...entry.attr };
      for (const field of ["allocatedBytes", "ioBlockSize", "dev", "ino", "nlink", "uid", "gid"] as const) delete attr[field];
      return { ...entry, attr };
    } };
    const result = await run(fs, ["file"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("Blocks: ?          IO Block: ?      regular file\n"));
    assert.ok(result.stdout.includes("Device: ?,?\tInode: ?           Links: ?\n"));
    assert.ok(result.stdout.includes("Uid: (    ?/       ?)   Gid: (    ?/       ?)\n"));
    const explicit = await run(fs, ["-c", "%b", "file"]);
    assert.equal(explicit.exitCode, 1);
    assert.equal(explicit.stdout, "");
    assert.match(explicit.stderr, /ENOTSUP/);
  } finally { await memory.destroy(); }
});

// Recorded GNU 9.4 stat -c %N, LC_ALL=C. Escape style does not escape spaces.
test("GNU QUOTING_STYLE supports plain, shell, C and locale forms for names and targets", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new Uint8Array());
    await symlinkFusePath(fs, "a b\n\\é", "/link");
    for (const [style, file, target] of [
      ["literal", "file", "a b\n\\é"],
      ["shell", "file", "'a b\n\\é'"],
      ["shell-always", "'file'", "'a b\n\\é'"],
      ["shell-escape", "file", "'a b'$'\\n''\\'$'\\303\\251'"],
      ["shell-escape-always", "'file'", "'a b'$'\\n''\\'$'\\303\\251'"],
      ["c", '"file"', '"a b\\n\\\\\\303\\251"'],
      ["c-maybe", "file", '"a b\\n\\\\\\303\\251"'],
      ["escape", "file", "a b\\n\\\\\\303\\251"],
      ["locale", "'file'", "'a b\\n\\\\\\303\\251'"],
      ["clocale", '"file"', '"a b\\n\\\\\\303\\251"'],
    ]) {
      const env = { QUOTING_STYLE: style!, LC_ALL: "C" };
      assert.deepEqual(await run(fs, ["-c", "%N", "file", "link"], env), {
        exitCode: 0, stdout: `${file}\n${file!.replace("file", "link")} -> ${target}\n`, stderr: "",
      }, style);
    }
    assert.deepEqual(await run(fs, ["-c", "%N", "link"], { QUOTING_STYLE: "locale", LC_ALL: "C.UTF-8", LANG: "C" }), {
      exitCode: 0, stdout: "‘link’ -> ‘a b\\n\\\\é’\n", stderr: "",
    });
    assert.deepEqual(await run(fs, ["-c", "%N", "file"]), { exitCode: 0, stdout: "'file'\n", stderr: "" });
    assert.deepEqual(await run(fs, ["-c", "%n|%s", "file"], { QUOTING_STYLE: "c" }), { exitCode: 0, stdout: "file|0\n", stderr: "" });
  } finally { await fs.destroy(); }
});
