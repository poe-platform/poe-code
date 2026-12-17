import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTimeoutCommand } from "./index.js";
import { parseDuration } from "./duration.js";

// GNU coreutils 9.4: underflowed operands disable the deadline (child status 7,
// stdout "done"); 3e-324 and 0x1.8p-1075 still time out (124, empty output).
// de_DE.UTF-8 accepts comma and dot, including hexadecimal fractions.
for (const [token, milliseconds] of [
  ["0.0005", 0.5], ["0.001", 1], ["0.0015", 1.5], ["0x1p-11", 0.48828125],
  ["1e-999", 0], ["-1e-999", 0], ["2e-324", 0], ["3e-324", Number.MIN_VALUE * 1000],
  ["0x1p-1075", 0], ["-0x1p-1075", 0], ["0x1.8p-1075", Number.MIN_VALUE * 1000],
  ["1e-999d", 0], ["1e999", Infinity], ["1e308d", Number.MAX_VALUE],
] as const) {
  test(`floating duration ${token}`, () => {
    assert.deepEqual(parseDuration(token), { kind: "value", milliseconds });
  });
}

const cases: { token: string; env: Record<string, string>; milliseconds?: number }[] = [
  { token: "0.0005", env: {}, milliseconds: 0.5 },
  { token: "0.001", env: {}, milliseconds: 1 },
  { token: "0.0015", env: {}, milliseconds: 1.5 },
  { token: "0,0005", env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 0.5 },
  { token: "0.0005", env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 0.5 },
  { token: "0x1,8p-10", env: { LANG: "de_DE.UTF-8" }, milliseconds: 1.46484375 },
  { token: "1,25e-2m", env: { LC_ALL: "fr_FR.UTF-8", LC_NUMERIC: "C" }, milliseconds: 750 },
  { token: ",0005", env: { LC_ALL: "", LC_NUMERIC: "", LANG: "de_DE.UTF-8" }, milliseconds: 0.5 },
  { token: "0,5", env: { LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" } },
  { token: "0,5", env: { LC_NUMERIC: "POSIX", LANG: "de_DE.UTF-8" } },
  { token: "0,5", env: { LANG: "C.UTF-8" } },
  { token: "0,5", env: { LANG: "zz_ZZ.UTF-8" } },
  { token: "0.0005", env: { LANG: "invalid_locale!" }, milliseconds: 0.5 },
  { token: "0,5", env: { LANG: "invalid_locale!" } },
  { token: "1,2.3", env: { LANG: "de_DE.UTF-8" } },
  { token: "1,2,3", env: { LANG: "de_DE.UTF-8" } },
  { token: "-0.0005", env: {} },
  { token: "-3e-324", env: {} },
  { token: "1e-999", env: {}, milliseconds: 0 },
  { token: "-0x1p-1075", env: {}, milliseconds: 0 },
];

for (const { token, env, milliseconds } of cases) {
  test(`timeout ${token} with ${JSON.stringify(env)}`, async () => {
    const delays: number[] = [];
    let wake!: () => void;
    let cleared = 0, launches = 0;
    let stdout = "", stderr = "";
    const result = await createTimeoutCommand({ scheduler: {
      now: () => 0,
      setTimeout(callback, delay) { wake = callback; delays.push(delay); return callback; },
      clearTimeout() { cleared++; },
    } }).execute({
      command: "timeout", args: ["--", token, "child"], cwd: "/", env,
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
      async invoke(_name, _args, options) {
        launches++;
        if (milliseconds) {
          assert.deepEqual(delays, [milliseconds]);
          assert.equal(options!.signal!.aborted, false);
          wake();
          assert.equal(options!.signal!.aborted, true);
          throw options!.signal!.reason;
        }
        await options!.stdout!.write(new TextEncoder().encode("done"));
        return { exitCode: 7 };
      },
    });
    assert.equal(result.exitCode, milliseconds === undefined ? 125 : milliseconds === 0 ? 7 : 124);
    assert.equal(stdout, milliseconds === 0 ? "done" : "");
    if (milliseconds === undefined) assert.ok(stderr.startsWith("timeout: invalid "), stderr);
    else assert.equal(stderr, "");
    assert.equal(launches, milliseconds === undefined ? 0 : 1);
    assert.deepEqual(delays, milliseconds ? [milliseconds] : []);
    assert.equal(cleared, milliseconds ? 1 : 0);
  });
}

for (const flags of [["--kill-after=0,00025"], ["-k", "0,00025"], ["-k0,00025"]]) {
  test(`fractional locale durations reach the host policy: ${flags.join(" ")}`, async () => {
    let calls = 0;
    const context: CommandContext = {
      command: "timeout", args: [...flags, "0,0005", "child"], cwd: "/", env: { LC_NUMERIC: "de_DE.UTF-8" },
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } },
      signal: new AbortController().signal,
    };
    const result = await createTimeoutCommand({
      async killAfterPolicy(_context, command, args, _options, policy) {
        calls++;
        assert.equal(command, "child");
        assert.deepEqual(args, []);
        assert.equal(policy.durationMilliseconds, 0.5);
        assert.equal(policy.killAfterMilliseconds, 0.25);
        return { exitCode: 124 };
      },
    }).execute(context);
    assert.equal(result.exitCode, 124);
    assert.equal(calls, 1);
  });
}

test("native timers that wake early retain the fractional remainder", async t => {
  const delays: number[] = [];
  let wake!: () => void;
  let now = 0;
  t.mock.method(globalThis.performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, milliseconds: number) => {
    wake = callback;
    delays.push(milliseconds);
    return 1;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  const result = await createTimeoutCommand().execute({
    command: "timeout", args: ["0.0015", "child"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
    signal: new AbortController().signal,
    async invoke(_name, _args, options) {
      assert.deepEqual(delays, [1.5]);
      now = 1;
      wake();
      assert.deepEqual(delays, [1.5, 0.5]);
      assert.equal(options!.signal!.aborted, false);
      now = 1.5;
      wake();
      assert.equal(options!.signal!.aborted, true);
      throw options!.signal!.reason;
    },
  });
  assert.equal(result.exitCode, 124);
});
