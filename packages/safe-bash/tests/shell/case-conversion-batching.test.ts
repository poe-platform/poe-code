import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { trimParameter } from "../../src/shell/parameter-trim.js";
import { shellValueBytes, shellValueFromBytes, type ValueAllocation } from "../../src/contracts/value.js";
import { setup } from "./helpers.js";

for (const operator of ["^^", ",,"]) test(`${operator} selectors only create promises at checkpoints`, async context => {
  const input = operator === "^^" ? "a" : "A";
  const output = operator === "^^" ? "A" : "a";
  const counts: Record<string, number[]> = {};
  for (const pattern of ["", "?", input, `[${input}]`]) {
    counts[pattern] = [];
    for (const size of [2048, 4096]) {
      const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: input.repeat(size) } });
      let observed: readonly string[] | undefined;
      shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        hook.enable();
        const result = await shell.exec(`observe "\${VALUE${operator}${pattern}}"`);
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(observed, [output.repeat(size)]);
        counts[pattern]!.push(promises);
      } finally { hook.disable(); await shell.dispose(); }
    }
  }
  context.diagnostic(JSON.stringify(counts));
  for (const [pattern, [small, large]] of Object.entries(counts)) {
    assert.ok(large! - small! < 1024, `per-character promises for ${pattern}: ${small}, ${large}`);
  }
  assert.ok(counts["?"]![1]! < counts[""]![1]! + 128, "wildcard overhead stays near the default");
});

test("case selectors preserve quoted question marks and expanded patterns", async context => {
  const { shell } = setup({ env: { VALUE: "a?B", PATTERN: "?" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('args "${VALUE^^?}" "${VALUE,,?}" "${VALUE^^\'?\'}" "${VALUE,,\\?}" "${VALUE^^$PATTERN}" "${VALUE^^"$PATTERN"}" "${VALUE^^""?}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["A?B", "a?b", "a?B", "a?B", "A?B", "a?B", "A?B"]);
});

test("case selectors still await extended pattern matches", async context => {
  const { shell } = setup({ env: { VALUE: "abCD" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('shopt -s extglob; args "${VALUE^^@(a|c)}" "${VALUE,,@(B|D)}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["AbCD", "abCd"]);
});

for (const byteMode of [false, true]) test(`wildcard conversion preserves chunk boundaries and raw bytes, byteMode=${byteMode}`, async () => {
  const prefix = "a".repeat(1023);
  const suffix = "ȿ𐐨éßİΣ";
  const input = shellValueFromBytes(Buffer.concat([Buffer.from(prefix + suffix), Uint8Array.of(255, 65)]));
  for (const [operator, expected] of [
    ["^^", "A".repeat(1023) + (byteMode ? suffix : "Ȿ𐐀ÉßİΣ")],
    [",,", prefix + (byteMode ? suffix : "ȿ𐐨éßiσ")],
    ["^", "A" + prefix.slice(1) + suffix],
    [",", prefix + suffix],
  ] as const) {
    const result = await trimParameter(input, [{ value: "?", literal: false }], operator, byteMode, {
      remaining: 100_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); },
    });
    assert.deepEqual(shellValueBytes(result), new Uint8Array(Buffer.concat([Buffer.from(expected), Uint8Array.of(255, operator === ",," ? 97 : 65)])));
  }
  for (const operator of ["^", ","]) {
    const input = shellValueFromBytes(Uint8Array.of(255, 97, 65));
    const result = await trimParameter(input, [{ value: "?", literal: false }], operator, byteMode, {
      remaining: 1000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); },
    });
    assert.deepEqual(shellValueBytes(result), Uint8Array.of(255, 97, 65));
  }
});

for (const pattern of ["?", "[ȿ]"]) test(`${pattern} case conversion admits UTF-8 growth before reserving output`, async () => {
  const reservations: number[] = [];
  const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
  const reason = new Error("output byte limit");
  await assert.rejects(trimParameter("ȿ", [{ value: pattern, literal: false }], "^^", false, {
    remaining: 10_000, signal: new AbortController().signal, exhausted() { throw reason; }, allocation,
  }, allocation, 2), error => error === reason);
  assert.ok(!reservations.includes(67), "the three-byte result buffer must not be reserved");
});

for (const pattern of ["?", "[a]"]) test(`${pattern} case conversion cooperates with live cancellation`, async () => {
  const controller = new AbortController();
  const reason = { cancelled: "case conversion" };
  const pending = trimParameter("a".repeat(100_000), [{ value: pattern, literal: false }], "^^", false, {
    remaining: 10_000_000, signal: controller.signal, exhausted() { assert.fail("unexpected limit"); },
  });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await assert.rejects(pending, error => error === reason); }
  finally { clearTimeout(timer); }
});
