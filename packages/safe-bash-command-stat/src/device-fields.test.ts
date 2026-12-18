import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem, type FuseStat } from "safe-bash-contracts";
import { createStatCommand, type StatCommandsOptions } from "./index.js";

async function run(args: string[], fs: FuseFileSystem, options: StatCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createStatCommand(options).execute({
    command: "stat", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.4: /dev/null has major 1, minor 3 and rdev 259 (0x103).
// Larger values exercise the Linux dev_t high-bit layout without native fixtures.
test("GNU stat renders exact device numbers and decimal device components", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
  const before = await statFusePath(memory, "/file");
  let metadata: Partial<FuseStat> = { type: "character", dev: 7n, rdevMajor: 1n, rdevMinor: 3n };
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    return { ...entry, attr: { ...entry.attr, ...metadata } };
  } };
  try {
    assert.deepEqual(await run(["-c", "%r|%R|%Hd|%Ld|%Hr|%Lr|%t|%T|%d|%D|%s", "/file"], fs), {
      exitCode: 0, stdout: "259|103|0|7|1|3|1|3|7|7|5\n", stderr: "",
    });
    metadata = { type: "character", dev: 0x123456789abcdef0n, rdevMajor: 0x12345678n, rdevMinor: 0x9abcdef0n };
    assert.deepEqual(await run(["--printf=%Hd|%Ld|%r|%R|%Hr|%Lr|%#020R|%08Hr|%.5Lr|%-4Hr", "/file"], fs), {
      exitCode: 0, stdout: "305421534|1737075696|1311771985900370160|123459abcde678f0|305419896|2596069104|0x00123459abcde678f0|305419896|2596069104|305419896", stderr: "",
    });
    metadata = { type: "character", rdevMajor: 0n, rdevMinor: 0n };
    assert.deepEqual(await run(["-c", "%r|%#R|%.0Hr|%04Lr", "/file"], fs), {
      exitCode: 0, stdout: "0|0||0000\n", stderr: "",
    });
    assert.deepEqual(await run(["-c", "%r|%R|%Hr|%Lr|%s", "/file"], memory), {
      exitCode: 0, stdout: "0|0|0|0|5\n", stderr: "",
    });
    assert.deepEqual(await statFusePath(memory, "/file"), before);
  } finally { await memory.destroy(); }
});

test("unavailable security contexts print a placeholder and fail without dropping other fields", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
    const result = await run(["-c", "%n|%3C|%s", "/file", "/file"], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "/file|  ?|5\n/file|  ?|5\n");
    assert.match(result.stderr, /security context/);
    assert.match(result.stderr, /ENOTSUP/);
  } finally { await fs.destroy(); }
});

test("device fields preserve missing metadata failures and output limits", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array());
  let metadata: Partial<FuseStat> = { type: "character" };
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    const attr = { ...entry.attr, ...metadata };
    delete attr.dev;
    return { ...entry, attr };
  } };
  try {
    for (const code of ["r", "R", "Hr", "Lr", "Hd", "Ld"]) {
      const result = await run([`--printf=prefix%${code}`, "/file"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /ENOTSUP/);
    }
    for (const format of ["%20Hr", "%.20Lr", "%Hr%Lr"]) {
      metadata = { type: "character", rdevMajor: 123456n, rdevMinor: 123456n };
      const result = await run(["-c", format, "/file"], fs, { limits: { maxOutputBytes: 10 } });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /EFBIG/);
    }
    for (const rdevMajor of [-1n, 0x100000000n]) {
      metadata = { type: "character", rdevMajor, rdevMinor: 0n };
      const result = await run(["-c", "%r", "/file"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /EIO/);
    }
    metadata = { uid: 1234, gid: 5678 };
    assert.deepEqual(await run(["-c", "%U|%G|%m|%u|%g", "/file"], fs), {
      exitCode: 0, stdout: "1234|5678|/|1234|5678\n", stderr: "",
    });
  } finally { await memory.destroy(); }
});

// Information output has the same invocation limits as ordinary metadata output.
test("stat help and version enforce argument and output budgets before writing", async t => {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  try {
    for (const flag of ["--help", "--version"]) {
      const normal = await run([flag], fs);
      assert.equal(normal.exitCode, 0);
      assert.equal(normal.stderr, "");
      assert.ok(normal.stdout.length > 0);
      for (const limits of [{ maxArgumentBytes: 1, maxOutputBytes: 1 }, { maxOutputBytes: 1 }]) {
        const result = await run([flag], fs, { limits });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("EFBIG"));
      }
      assert.deepEqual(await run([flag], fs, { limits: {
        maxArgumentBytes: flag.length, maxOutputBytes: new TextEncoder().encode(normal.stdout).length,
      } }), normal);
    }
    assert.equal(lookup.mock.callCount(), 0);
  } finally { await fs.destroy(); }
});
