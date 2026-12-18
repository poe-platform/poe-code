import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext) {
  t.mock.method(Date, "now", () => Date.UTC(2026, 11, 18, 12));
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a", new Uint8Array(5));
  await symlinkFusePath(fs, "a", "/link");
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const link = entry.attr.type === "symlink";
    return { ...entry, attr: { ...entry.attr, ino: link ? 43n : 42n,
      allocatedBytes: link ? 0n : 1536n, mode: link ? 0o120777 : 0o104750,
      nlink: link ? 1n : 2n, uid: 0, gid: 1234,
      mtimeNs: BigInt(Date.UTC(2026, 11, 17, 3, 4)) * 1_000_000n } };
  });
  let live = 0, peak = 0;
  async function run(args: readonly string[], options: Partial<CommandContext> = {}) {
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { assert.ok(bytes.length <= 4096); stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
      ...options,
    });
    assert.equal(live, 0);
    return { ...result, stdout, stderr };
  }
  return { fs, run, get peak() { return peak; } };
}

const file = "       42      2 -rwsr-x---   2 root     1234            5 Dec 17 03:04 /a\n";
const link = "       43      0 lrwxrwxrwx   1 root     1234            1 Dec 17 03:04 /link -> a\n";

// GNU findutils 4.9.0 Print File Information: ls -dils fields and C escaping.
test("ls renders file and symlink metadata without opening payloads", async t => {
  const { fs, run } = await fixture(t);
  t.mock.method(fs, "open", async () => assert.fail("listing must not open payloads"));
  assert.deepEqual(await run(["/a", "/link", "-ls"]), { exitCode: 0, stdout: file + link, stderr: "" });
  assert.deepEqual(await run(["/a", "-print"]), { exitCode: 0, stdout: "/a\n", stderr: "" });
  assert.deepEqual(await run(["/a", "-false", "-ls"]), { exitCode: 0, stdout: "", stderr: "" });
});

test("ls uses POSIXLY_CORRECT 512-byte blocks and virtual timezone", async t => {
  const { run } = await fixture(t);
  assert.deepEqual(await run(["/a", "-ls"], { env: { LC_ALL: "C", TZ: "UTC", POSIXLY_CORRECT: "" } }),
    { exitCode: 0, stdout: file.replace("42      2", "42      3"), stderr: "" });
  assert.equal((await run(["/a", "-ls"], { env: { TZ: "UTC-2" } })).stdout, file.replace("03:04", "05:04"));
  t.mock.method(Date, "now", () => Date.UTC(2028, 0, 1));
  assert.equal((await run(["/a", "-ls"])).stdout, file.replace("03:04", " 2026"));
  t.mock.method(Date, "now", () => Date.UTC(2025, 0, 1));
  assert.equal((await run(["/a", "-ls"])).stdout, file.replace("03:04", " 2026"));
});

test("ls escapes spaces, quotes, backslashes, controls and non-ASCII name bytes", async t => {
  const { fs, run } = await fixture(t);
  const name = '/a b\t\n"\\é';
  await writeFuseFile(fs, name, new Uint8Array(5));
  assert.equal((await run([name, "-ls"])).stdout, file.replace("/a\n", '/a\\ b\\t\\n\\"\\\\\\303\\251\n'));
});

test("fls creates or truncates an output even without matches and shares action order", async t => {
  const { fs, run } = await fixture(t);
  for (const existing of [false, true]) {
    if (existing) await writeFuseFile(fs, "/out", new TextEncoder().encode("sentinel"));
    assert.deepEqual(await run(["/a", "-false", "-fls", "/out"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await readFuseFile(fs, "/out")).length, 0);
  }
  assert.deepEqual(await run(["/a", "-fls", "/out", "-ls", "-fls", "./out"]), { exitCode: 0, stdout: file, stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), file + file);
});

test("ls reports missing metadata and closes link lookups on read failure", async t => {
  const { fs, run } = await fixture(t);
  t.mock.method(fs, "readlink", async () => { throw new FsError("EIO", { syscall: "readlink" }); });
  const lookup = t.mock.method(fs, "lookup"), forget = t.mock.method(fs, "forget");
  const result = await run(["/link", "-ls"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  const lookups = await Promise.allSettled(lookup.mock.calls.map(call => call.result));
  assert.equal(forget.mock.callCount(), lookups.filter(result => result.status === "fulfilled").length);
  const previous = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof previous>) => {
    const entry = await previous(...args);
    const { allocatedBytes: ignored, ...attr } = entry.attr;
    void ignored;
    return { ...entry, attr };
  });
  const missing = await run(["/a", "-ls"]);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.ok(missing.stderr.includes("allocatedBytes unavailable"), missing.stderr);
});


test("listing resolves owners from virtual account databases once and falls back to numeric IDs", async t => {
  const { fs, run } = await fixture(t);
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("admin:x:0:0::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("team:x:1234:\n"));
  const lookup = t.mock.method(fs, "lookup");
  const expected = file.replace("root    ", "admin   ").replace("1234    ", "team    ");
  assert.deepEqual(await run(["/a", "-ls", "-ls"]), { exitCode: 0, stdout: expected + expected, stderr: "" });
  assert.equal(lookup.mock.calls.filter(call => ["passwd", "group"].includes(new TextDecoder().decode(call.arguments[1]))).length, 2);
});

test("listing bounds scratch across repeated rows and releases on sink failure", async t => {
  const state = await fixture(t);
  const result = await state.run([...Array<string>(128).fill("/a"), "-ls"]);
  assert.equal(result.stdout, file.repeat(128));
  assert.ok(state.peak < 128 * 1024);
  const failed = await state.run(["/link", "-ls"], { stdout: { async write() { throw new FsError("EIO", { syscall: "write" }); } } });
  assert.equal(failed.exitCode, 1);
});


test("listing follows symlinks only under the selected follow policy", async t => {
  const { run } = await fixture(t);
  assert.deepEqual(await run(["-L", "/link", "-ls"]), { exitCode: 0, stdout: file.replace("/a\n", "/link\n"), stderr: "" });
});

test("listing preserves opaque name and target bytes as octal escapes", async t => {
  const { fs, run } = await fixture(t);
  const { createCommandArguments, shellValueFromBytes } = await import("safe-bash-contracts");
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent, name.length === 1 && name[0] === 255 ? Uint8Array.of(97) : name, options));
  const argv = createCommandArguments([shellValueFromBytes(Uint8Array.of(47, 255)), "-ls"]);
  assert.equal((await run(argv.args, { argumentValues: argv })).stdout, file.replace("/a\n", "/\\377\n"));
  t.mock.method(fs, "readlink", async () => Uint8Array.of(255));
  assert.equal((await run(["/link", "-ls"])).stdout, link.replace(" -> a\n", " -> \\377\n"));
});

// GNU findutils 4.9.0 lib/listfile.c uses 180 days and one hour of future clock skew.
for (const [ageSeconds, recent] of [[180 * 86400, true], [180 * 86400 + 1, false], [-3600, true], [-3601, false]] as const) {
  test(`listing recent-time boundary at age ${ageSeconds} seconds`, async t => {
    const { run } = await fixture(t);
    t.mock.method(Date, "now", () => Date.UTC(2026, 11, 17, 3, 4) + ageSeconds * 1000);
    assert.equal((await run(["/a", "-ls"])).stdout, recent ? file : file.replace("03:04", " 2026"));
  });
}
