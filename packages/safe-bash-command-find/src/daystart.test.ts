import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(args: string[], overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0 parser.c: parse_daystart subtracts the current local
// hour/minute/second, retaining the current offset on a DST transition day.
// parse_time and do_parse_xmin keep fixed 24-hour and 60-second intervals.
for (const [timezone, clock, origin] of [
  ["UTC", "2026-06-02T12:00:00.123Z", "2026-06-02T00:00:00Z"],
  ["America/New_York", "2026-03-08T16:00:00.123Z", "2026-03-08T04:00:00Z"],
  ["EST5EDT,M3.2.0/2,M11.1.0/2", "2026-11-01T17:00:00.123Z", "2026-11-01T05:00:00Z"],
]) {
  for (const field of ["a", "c", "m"]) {
    test(`find -daystart affects only later ${field}time/${field}min tests in ${timezone}`, async t => {
      t.mock.method(Date, "now", () => Date.parse(clock!));
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/a", new Uint8Array());
      const lookup = fs.lookup.bind(fs);
      const timestamp = BigInt(Date.parse(origin!) - 30 * 60_000) * 1_000_000n;
      t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
        const entry = await lookup(...args);
        return { ...entry, attr: { ...entry.attr, [`${field}timeNs`]: timestamp } };
      });
      const context = { fs, env: { TZ: timezone! } };
      for (const [predicate, amount] of [[`-${field}time`, "1"], [`-${field}min`, "1471"]]) {
        assert.deepEqual(await run(["/a", predicate!, amount!], context),
          { exitCode: 0, stdout: "", stderr: "" });
        assert.deepEqual(await run(["/a", "-daystart", predicate!, amount!], context),
          { exitCode: 0, stdout: "/a\n", stderr: "" });
        assert.deepEqual(await run(["/a", "!", predicate!, amount!, "-daystart", predicate!, amount!], context),
          { exitCode: 0, stdout: "/a\n", stderr: "" });
        assert.deepEqual(await run(["/a", "-daystart", "-daystart", predicate!, amount!], context),
          { exitCode: 0, stdout: "/a\n", stderr: "" });
      }
      assert.deepEqual(await run(["/a", "-false", "-a", "-daystart", "-o", `-${field}time`, "1"], context),
        { exitCode: 0, stdout: "/a\n", stderr: "" });
    });
  }
}

test("find -daystart retains age boundaries and leaves newer dates relative to invocation", async t => {
  const midnight = Date.UTC(2026, 5, 2);
  t.mock.method(Date, "now", () => midnight + 12 * 3_600_000);
  const fs = createMemoryFuseFileSystem();
  const stamps = { before: BigInt(midnight) * 1_000_000n - 1n,
    midnight: BigInt(midnight) * 1_000_000n, after: BigInt(midnight) * 1_000_000n + 1n };
  for (const name of Object.keys(stamps)) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, mtimeNs: stamps[new TextDecoder().decode(args[1]) as keyof typeof stamps] } };
  });
  for (const [operand, expected] of [["0", "after\n"], ["1", "before\nmidnight\n"], ["+0", "before\n"], ["-1", "before\nmidnight\nafter\n"]]) {
    assert.deepEqual(await run([...Object.keys(stamps), "-daystart", "-mtime", operand!], { fs }),
      { exitCode: 0, stdout: expected, stderr: "" });
  }
  assert.deepEqual(await run(["after", "-daystart", "!", "-newermt", "now"], { fs }),
    { exitCode: 0, stdout: "after\n", stderr: "" });
});

for (const failure of ["timezone", "clock", "operand"] as const) {
  test(`find -daystart rejects invalid ${failure} before actions and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/keep", new Uint8Array());
    t.mock.method(Date, "now", () => failure === "clock" ? 8_640_000_000_000_001 : Date.UTC(2026, 5, 2, 12));
    let held = 0, reservations = 0;
    const result = await run(["/keep", "-delete", "-daystart", "-mtime", failure === "operand" ? "9007199254740991" : "1"], {
      fs, env: { TZ: failure === "timezone" ? "invalid zone!" : "UTC" },
      memoryBudget: { reserve(bytes) { held += bytes; reservations++; return () => { held -= bytes; }; } },
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, failure === "timezone" ? /virtual TZ/ : failure === "clock" ? /clock|supported range/ : /out of range/);
    assert.ok(reservations > 0);
    assert.equal(held, 0);
    assert.ok(await statFusePath(fs, "/keep"));
  });
}

for (const failure of ["work", "memory", "abort"] as const) {
  test(`find -daystart preserves ${failure} denial before actions`, async () => {
    const reason = new Error(failure);
    let held = 0;
    await assert.rejects(run(["/", "-daystart", "-print"], {
      checkBudget() { if (failure === "work" && held) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (failure === "memory") throw reason;
        held += bytes;
        return () => { held -= bytes; };
      } },
      signal: failure === "abort" ? AbortSignal.abort(reason) : new AbortController().signal,
      stdout: { async write() { assert.fail("unexpected action"); } },
    }), error => error === reason);
    assert.equal(held, 0);
  });
}
