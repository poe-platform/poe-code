import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { proxyFs, run } from "./helpers.js";

// Recorded file/libmagic 5.45 results, retaining the package's documented format descriptions.
test("short version exits before reading later operands", async () => {
  const expected = await run(["--version"]);
  const result = await run(["-v", "-f", "missing"]);
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected.stdout);
});

test("error mode reports missing operands with failing status and continues", async () => {
  for (const flag of ["-E", "--error"]) {
    const result = await run([flag, "-b", "missing", "-"], {}, { stdin: toByteSource("hello\n") });
    assert.equal(result.exitCode, 1); assert.equal(result.stderr, "");
    assert.equal(result.stdout, "ERROR: cannot stat `missing' (No such file or directory)\nASCII text\n");
  }
  assert.equal((await run(["missing"])).exitCode, 0);
});

test("no-pad and raw independently control filename rendering", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a", "longname", "bad\nname"]) await writeFuseFile(fs, "/" + name, Buffer.from("hello\n"));
  for (const flag of ["-N", "--no-pad"]) {
    const result = await run([flag, "a", "longname"], {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a: ASCII text\nlongname: ASCII text\n");
  }
  for (const flag of ["-r", "--raw"]) {
    const result = await run([flag, "bad\nname"], {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, "bad\nname: ASCII text\n");
  }
});

test("keep-going and exclusions reach the shared classifier", async () => {
  for (const [flags, expected] of [
    [["-k"], "JSON text data\\012- , ASCII text\n"],
    [["--keep-going", "--raw"], "JSON text data\n- , ASCII text\n"],
    [["-ki"], "application/json\\012- text/plain; charset=us-ascii\n"],
    [["-ejson"], "ASCII text\n"],
    [["--exclude=json", "-e", "ascii"], "data\n"],
    [["--exclude-quiet=unknown"], "JSON text data\n"],
  ] as const) {
    const result = await run(["-b", ...flags, "-"], {}, { stdin: toByteSource('{"a":1}\n') });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); assert.equal(result.stdout, expected);
  }
});

test("parameters bound actual file reads and cannot raise caller limits", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
  const sizes: number[] = [];
  const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
    sizes.push(args[3]); return memory.read(...args);
  } });
  for (const flag of [["-Pbytes=4"], ["--parameter", "bytes=4"], ["--parameter=bytes=4"]]) {
    sizes.length = 0;
    const result = await run(["-b", ...flag, "input"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    assert.equal(result.stdout, "ASCII text, with no line terminators\n");
    assert.deepEqual(sizes, [4]);
  }
  const limited = await run(["-b", "-Pbytes=99999", "input"], { limits: { maxSniffBytes: 4 } }, { fs });
  assert.equal(limited.stdout, "ASCII text, with no line terminators\n");
  const encoding = await run(["-b", "-Pencoding=4", "input"], {}, { fs });
  assert.equal(encoding.stdout, "ASCII text, with no line terminators\n");
});

test("preserve-date prevents access-time changes on retained file handles", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
  for (const flag of ["-p", "--preserve-date"]) {
    await setattrFusePath(fs, "/input", { atimeNs: 123n, mtimeNs: 456n });
    const result = await run([flag, "-b", "input"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "ASCII text\n");
    const stat = await statFusePath(fs, "/input");
    assert.equal(stat.atimeNs, 123n); assert.equal(stat.mtimeNs, 456n);
  }
});

test("invalid controls fail before input and synchronous execution defers", async () => {
  for (const flags of [["-e"], ["-eunknown"], ["-P"], ["-Pbytes=-1"], ["-Pbytes=1x"], ["-Punknown=4"], ["--raw=yes"]]) {
    const result = await run(flags);
    assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.notEqual(result.stderr, "");
  }
  for (const flag of ["-E", "-k", "-ejson", "-N", "-r", "-p", "-Pbytes=4"]) {
    assert.equal(evalSyncFile(Buffer.from("hello\n"), [flag, "-"]), undefined);
  }
});

test("preserve-date rejects unsupported handles before reading and releases them", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
  let releases = 0;
  const fs = proxyFs(memory, {
    setIoFlags: undefined,
    async read() { assert.fail("must not read without access-time preservation"); },
    async release(...args: Parameters<typeof memory.release>) { releases++; return memory.release(...args); },
  });
  const result = await run(["-p", "input"], {}, { fs });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.match(result.stderr, /noatime support/); assert.equal(releases, 1);
});

test("all-match and excluded-magic inspection reaches later bytes and retains limits", async () => {
  const pdf = "%PDF-1.7\n" + "x".repeat(40);
  for (const flags of [["-k"], ["-e", "soft"]]) {
    let pulls = 0, closed = false;
    const stdin = (async function* () {
      try { pulls++; yield Buffer.from(pdf); pulls++; yield Buffer.from("\n"); }
      finally { closed = true; }
    })();
    const result = await run(["-b", ...flags, "-"], {}, { stdin });
    assert.equal(result.exitCode, 0); assert.equal(pulls, 2); assert.equal(closed, true);
    assert.match(result.stdout, /ASCII text/);
    assert.doesNotMatch(result.stdout, /no line terminators/);
    const limited = await run(["-b", ...flags, "-"], { limits: { maxInputBytes: 4 } }, { stdin: toByteSource(pdf) });
    assert.equal(limited.exitCode, 1); assert.match(limited.stderr, /input limit/);
  }
  const limited = await run(["-bkr", "-"], { limits: { maxOutputBytes: 12 } }, { stdin: toByteSource('{"a":1}\n') });
  assert.equal(limited.exitCode, 1); assert.ok(limited.stdoutBytes.length + limited.stderrBytes.length <= 12);
});

test("new controls apply at each filename-list position and zero bytes reads nothing", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from('{"a":1}\n'));
  await writeFuseFile(fs, "/names", Buffer.from("input\n"));
  const result = await run(["-b", "-f", "names", "-ejson", "-f", "names", "-Pbytes=4", "input"], {}, { fs });
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "JSON text data\nASCII text\nASCII text, with no line terminators\n");
  const empty = await run(["-b", "-Pbytes=0", "input"], {}, {
    fs: proxyFs(fs, { async openSnapshot() { assert.fail("zero byte cap must not open content"); } }),
  });
  assert.equal(empty.exitCode, 0); assert.equal(empty.stdout, "empty\n");
});
