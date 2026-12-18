import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext, stat: { [Key in keyof FuseStat]?: FuseStat[Key] | undefined } = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, atimeNs: 1_000_000_001n, ctimeNs: 2_000_000_002n,
      mtimeNs: 3_000_000_003n, birthtimeNs: 4_000_000_004n, ...stat } };
  });
  return async (format: string, options: Partial<CommandContext> = {}) => {
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/a", "-printf", format], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { assert.ok(bytes.length <= 4096); stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
    });
    return { ...result, stdout, stderr };
  };
}

// GNU findutils 4.9 Time Directives: fractional width is deliberately unspecified.
test("find printf selects independent access, change, modification and birth timestamps", async t => {
  const run = await fixture(t);
  const result = await run("%p|%A@|%C@|%T@|%B@|%%");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  const fields = result.stdout.split("|");
  assert.equal(fields.shift(), "/a");
  assert.equal(fields.pop(), "%");
  assert.deepEqual(fields.map(Number), [1.000000001, 2.000000002, 3.000000003, 4.000000004]);
});

for (const instant of [-1n, -1_000_000_001n, 0n, 1_000_000_001n]) {
  test(`find printf epoch preserves nanoseconds at ${instant}`, async t => {
    const run = await fixture(t, { mtimeNs: instant });
    const result = await run("%T@");
    assert.equal(result.exitCode, 0);
    assert.equal(Number(result.stdout), Number(instant) / 1e9);
  });
}

test("find printf does not substitute another timestamp for unknown birth time", async t => {
  const run = await fixture(t, { birthtimeNs: undefined });
  assert.deepEqual(await run("[%B@][%BY][%T@]"), { exitCode: 0, stdout: "[][][3.000000003]", stderr: "" });
});

for (const [tz, date, time, zone] of [
  ["UTC", "2020-06-01", "00:00:00", "UTC"],
  ["EST5EDT", "2020-05-31", "20:00:00", "EDT"],
  ["America/New_York", "2020-05-31", "20:00:00", "EDT"],
] as const) {
  test(`find printf calendar selectors use virtual TZ ${tz}`, async t => {
    const run = await fixture(t, { mtimeNs: 1_590_969_600_123_456_789n });
    const result = await run("%TY-%Tm-%Td|%TH:%TM:%TS|%TT|%T+|%TZ", { env: { TZ: tz } });
    assert.deepEqual(result, { exitCode: 0, stdout: `${date}|${time}.123456789|${time}.123456789|${date}+${time}.123456789|${zone}`, stderr: "" });
  });
}

test("find printf negative calendar fractions belong to the preceding second", async t => {
  const run = await fixture(t, { mtimeNs: -1n });
  assert.deepEqual(await run("%T+"), { exitCode: 0, stdout: "1969-12-31+23:59:59.999999999", stderr: "" });
});

for (const format of ["%T", "%AQ", "%C?", "%B%"] as const) {
  test(`find rejects incomplete or unsupported time selector ${format} before traversal`, async t => {
    const run = await fixture(t);
    const result = await run(`prefix${format}`);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /printf/);
  });
}

for (const outcome of ["success", "sink failure", "cancellation"] as const) {
  test(`find timestamp scratch is released after ${outcome}`, async t => {
    const run = await fixture(t);
    let live = 0, peak = 0, writes = 0;
    const controller = new AbortController();
    const reason = new Error(outcome);
    const result = run("%T+", {
      args: ["/a", "/a", "/a", "-printf", "%T+"], signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        peak = Math.max(peak, live);
        assert.ok(live < 64 * 1024);
        return () => { live -= bytes; };
      } },
      stdout: { async write(bytes) {
        writes++;
        assert.ok(bytes.length <= 4096);
        assert.ok(live >= bytes.length);
        if (outcome === "sink failure") throw reason;
        if (outcome === "cancellation") controller.abort(reason);
      } },
    });
    if (outcome === "cancellation") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, outcome === "success" ? 0 : 1);
    assert.equal(writes, outcome === "cancellation" ? 1 : 3);
    assert.ok(peak > 0);
    assert.equal(live, 0);
  });
}

test("find epoch selectors do not require a valid calendar timezone", async t => {
  const run = await fixture(t);
  const result = await run("%T@", { env: { TZ: "invalid zone!" } });
  assert.equal(result.exitCode, 0);
  assert.equal(Number(result.stdout), 3.000000003);
});

for (const [directive, field] of [["A", "atimeNs"], ["C", "ctimeNs"], ["T", "mtimeNs"]] as const) {
  test(`find reports unavailable ${field} instead of using another timestamp`, async t => {
    const run = await fixture(t, { [field]: undefined });
    const result = await run(`%${directive}@`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /timestamp unavailable/);
  });
}

test("find releases timestamp storage if calendar formatting admission fails", async t => {
  const run = await fixture(t);
  let reservations = 0;
  await run("%T+", { memoryBudget: { reserve() { reservations++; return () => {}; } } });
  const denied = new Error("calendar memory denied");
  for (let limit = 1; limit <= reservations; limit++) {
    let attempts = 0, live = 0;
    const result = await run("%T+", { memoryBudget: { reserve(bytes) {
      if (++attempts === limit) throw denied;
      live += bytes;
      return () => { live -= bytes; };
    } } }).catch(error => { assert.equal(error, denied); return { exitCode: 1 }; });
    assert.equal(result.exitCode, 1);
    assert.equal(live, 0);
  }
});
