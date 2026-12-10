import { mkdirFusePath, readFuseFile, type FuseFileSystem, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

import { run } from "./helpers.js";

async function fixture(nanoseconds: bigint, missing?: keyof FuseStat): Promise<FuseFileSystem> {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await writeFuseFile(backing, "/work/file", Uint8Array.of(0, 255, 10));
  const core = backing;
  return { ...core, async lookup(...args) {
    const entry = await core.lookup(...args);
    if (entry.attr.type !== "file") return entry;
    const stat = { ...entry.attr, atimeNs: nanoseconds, mtimeNs: nanoseconds, ctimeNs: nanoseconds, birthtimeNs: nanoseconds };
    return { ...entry, attr: new Proxy(stat, { get(value, field) { return field === missing ? undefined : Reflect.get(value, field); } }) };
  } };
}

const cases: readonly (readonly [bigint, string])[] = [
  [0n, "1970-01-01 00:00:00.000000000"],
  [0n, "1970-01-01 00:00:00.000000000"],
  [1000000000n, "1970-01-01 00:00:01.000000000"],
  [-1000000000n, "1969-12-31 23:59:59.000000000"],
  [1000000n, "1970-01-01 00:00:00.001000000"],
  [-1000000n, "1969-12-31 23:59:59.999000000"],
  [1001000000n, "1970-01-01 00:00:01.001000000"],
  [-1001000000n, "1969-12-31 23:59:58.999000000"],
  [125000n, "1970-01-01 00:00:00.000125000"],
  [-125000n, "1969-12-31 23:59:59.999875000"],
  [123456789n, "1970-01-01 00:00:00.123456789"],
  [-123456789n, "1969-12-31 23:59:59.876543211"],
  [1n, "1970-01-01 00:00:00.000000001"],
  [-1n, "1969-12-31 23:59:59.999999999"],
  [0n, "1970-01-01 00:00:00.000000000"],
  [0n, "1970-01-01 00:00:00.000000000"],
  [1n, "1970-01-01 00:00:00.000000001"],
  [-1n, "1969-12-31 23:59:59.999999999"],
  [0n, "1970-01-01 00:00:00.000000000"],
  [0n, "1970-01-01 00:00:00.000000000"],
  [999999999n, "1970-01-01 00:00:00.999999999"],
  [1000000000n, "1970-01-01 00:00:01.000000000"],
  [-999999999n, "1969-12-31 23:59:59.000000001"],
  [-1000000000n, "1969-12-31 23:59:59.000000000"],
  [86400000000000n, "1970-01-02 00:00:00.000000000"],
  [-86400000000000n, "1969-12-31 00:00:00.000000000"],
  [300000n, "1970-01-01 00:00:00.000300000"],
  [946684800123000000n, "2000-01-01 00:00:00.123000000"],
  [1700000000000000000n, "2023-11-14 22:13:20.000000000"],
  [1700000000123000000n, "2023-11-14 22:13:20.123000000"],
  [1700000000123456000n, "2023-11-14 22:13:20.123456000"],
  [1700000000123456800n, "2023-11-14 22:13:20.123456800"],
  [-1700000000123456000n, "1916-02-18 01:46:39.876544000"],
  [8640000000000000000000n, "+275760-09-13 00:00:00.000000000"],
  [-8640000000000000000000n, "-271821-04-20 00:00:00.000000000"],
];

for (const [nanoseconds, expected] of cases) test(`stat human nanosecond timestamp ${nanoseconds}`, async () => {
  const fs = await fixture(nanoseconds);
  const result = await run("stat", ["--printf=%x|%y|%z|%w", "file"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), Array(4).fill(`${expected} +0000`).join("|"));
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(0, 255, 10));
});

test("stat routed whole-second %Y:%y and historical author timestamps use GNU nine columns", async () => {
  const result = await run("stat", ["-c", "%Y:%y", "file"], await fixture(1700000000000000000n));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "1700000000:2023-11-14 22:13:20.000000000 +0000\n");
  const report = await run("stat", ["file"], await fixture(946684800123000000n));
  assert.equal(report.exitCode, 0, report.stderr);
  for (const label of ["Access", "Modify", "Change", " Birth"]) assert.ok(report.stdout.toString().includes(`${label}: 2000-01-01 00:00:00.123000000 +0000`));
});

test("stat human missing birth remains a dash; missing required time is unsupported", async () => {
  const birth = await run("stat", ["-c%w", "file"], await fixture(0n, "birthtimeNs"));
  assert.equal(birth.exitCode, 0, birth.stderr);
  assert.equal(birth.stdout.toString(), "-\n");
  for (const [format, field] of [["%x", "atimeNs"], ["%y", "mtimeNs"], ["%z", "ctimeNs"], ["%W", "birthtimeNs"]] satisfies [string, keyof FuseStat][]) {
    const result = await run("stat", [`--printf=prefix${format}`, "file"], await fixture(0n, field));
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /ENOTSUP/u);
  }
});

test("stat human out-of-Date-range timestamps fail before operand output", async () => {
  for (const nanoseconds of [8640000000000001000000n, -8640000000000001000000n, 10n ** 309n]) for (const format of ["%x", "%y", "%z", "%w"]) {
    const result = await run("stat", [`--printf=prefix${format}`, "file"], await fixture(nanoseconds));
    assert.equal(result.exitCode, 1, `${nanoseconds} ${format}`);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /EIO/u);
  }
});

test("stat human width, string precision, and exact output byte limits remain bounded", async () => {
  const fs = await fixture(125000n);
  const expected = "1970-01-01 00:00:00.000125000 +0000";
  assert.equal(expected.length, 35);
  const exact = await run("stat", ["--printf=%y", "file"], fs, { limits: { maxOutputBytes: 35 } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout.toString(), expected);
  const aligned = await run("stat", ["--printf=[%38y][%-38y][%.23y]", "file"], fs);
  assert.equal(aligned.exitCode, 0, aligned.stderr);
  assert.equal(aligned.stdout.toString(), `[   ${expected}][${expected}   ][${expected.slice(0, 23)}]`);
  for (const [argument, limit] of [["--printf=%y", 34], ["-c%y", 35], ["--printf=%36y", 35], ["--printf=%.100000y", 35]] satisfies [string, number][]) {
    const result = await run("stat", [argument, "file"], fs, { limits: { maxOutputBytes: limit } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /limit/u);
  }
  const newline = await run("stat", ["-c%y", "file"], fs, { limits: { maxOutputBytes: 36 } });
  assert.equal(newline.exitCode, 0, newline.stderr);
  assert.equal(newline.stdout.toString(), `${expected}\n`);
});
