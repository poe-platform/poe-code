import assert from "node:assert/strict";
import { test } from "node:test";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ownedShellSource } from "../../src/shell/source-value.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { ValueArena } from "../../src/shell/value-state.js";
import { setup } from "./helpers.js";

test("byte-backed eval decodes long valid spans without per-character conversions", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const fromCodePoint = String.fromCodePoint;
  let conversions = 0;
  context.mock.method(String, "fromCodePoint", (...points: number[]) => {
    conversions++;
    return fromCodePoint(...points);
  });
  for (const size of [8192, 32768]) {
    conversions = 0;
    const result = await shell.exec("for i in {1..3}; do eval \"$script\" $'\\xff'; done; say \"$i\"", {
      state: { cwd: "/", variables: { script: ": # " + "a".repeat(size) } },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "3\n", ""]);
    assert.ok(conversions < 32, `${size} valid bytes caused ${conversions} individual conversions`);
  }
});

test("source values retain UTF-16 offsets, BOMs and individual malformed bytes", context => {
  const arena = new ValueArena(Infinity, Infinity, () => {});
  context.after(() => arena.close());
  const encoder = new TextEncoder();
  const prefix = "\ufeffAé€😀\ufffd";
  const suffix = "\ufeff𐀀z";
  for (const invalid of [
    [0xff, 0x80], [0xc0, 0xaf], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80],
    [0xf0, 0x80, 0x80, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82], [0xf5, 0xff],
  ]) {
    const bytes = Uint8Array.from([...encoder.encode(prefix), ...invalid, ...encoder.encode(suffix), 0xc2]);
    const scope = arena.scope();
    try {
      const source = ownedShellSource(shellValueFromBytes(bytes), new ParseBudget(), scope);
      assert.equal(source.text, prefix + "\ufffd".repeat(invalid.length) + suffix + "\ufffd");
      assert.deepEqual([...source.values].map(([offset, value]) => [offset, [...shellValueBytes(value)]]), [
        ...invalid.map((byte, index) => [prefix.length + index, [byte]]),
        [prefix.length + invalid.length + suffix.length, [0xc2]],
      ]);
    } finally { scope.close(); }
  }
});

test("valid and empty source spans preserve their complete text", context => {
  const arena = new ValueArena(Infinity, Infinity, () => {});
  context.after(() => arena.close());
  for (const text of ["", "\ufeffé😀\u0000\ufffd", "\u007f\u0080\u07ff\u0800\ud7ff\ue000\uffff\u{10000}\u{10ffff}"]) {
    const scope = arena.scope();
    try {
      const source = ownedShellSource(shellValueFromBytes(new TextEncoder().encode(text)), new ParseBudget(), scope);
      assert.equal(source.text, text);
      assert.equal(source.values.size, 0);
    } finally { scope.close(); }
  }
});

test("source decoding preserves parse, byte and field budget boundaries", () => {
  const value = shellValueFromBytes(Uint8Array.from([...new TextEncoder().encode("é".repeat(128)), 0xff, 0xfe]));
  for (const [parseUnits, bytes, fields, limit] of [
    [4, 1228, 6, undefined],
    [3, 1228, 6, "maxParseUnits"],
    [4, 1227, 6, "maxExpansionBytes"],
    [4, 1228, 5, "maxExpansionFields"],
  ] as const) {
    const budget = new ParseBudget(parseUnits);
    const arena = new ValueArena(bytes, fields, () => {});
    const scope = arena.scope();
    try {
      if (limit) assert.throws(() => ownedShellSource(value, budget, scope), error => error instanceof ShellLimitError && error.limit === limit);
      else {
        ownedShellSource(value, budget, scope);
        assert.equal(budget.admittedUnits, 4);
        assert.deepEqual(arena.usage, { bytes: 1228, slots: 6 });
      }
    } finally { scope.close(); arena.close(); }
    assert.deepEqual(arena.usage, { bytes: 0, slots: 0 });
  }
});

test("source decoding preserves cancellation identity", context => {
  const reason = new Error("cancel decoding");
  const arena = new ValueArena(Infinity, Infinity, () => {});
  context.after(() => arena.close());
  assert.throws(() => ownedShellSource(shellValueFromBytes(Uint8Array.of(0xff)),
    new ParseBudget(Infinity, AbortSignal.abort(reason)), arena.scope()), error => error === reason);
});
