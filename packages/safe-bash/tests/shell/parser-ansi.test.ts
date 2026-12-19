import assert from "node:assert/strict";
import { test } from "node:test";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { parseShellUnit, type Script } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";

function literalValue(script: Script) {
  const command = script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  const part = command.words[1]!.parts[0]!;
  assert.equal(part.kind, "text");
  if (part.kind !== "text") throw new Error("Expected literal text");
  return part.byteValue ?? part.value;
}

for (const length of [10_000, 300_000]) {
  test(`ANSI-C literals encode bounded spans for ${length} characters`, context => {
    const literal = "a".repeat(length);
    const encode = TextEncoder.prototype.encode;
    let calls = 0;
    let maximum = 0;
    context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, input = "") {
      calls++;
      maximum = Math.max(maximum, input.length);
      return encode.call(this, input);
    });
    assert.equal(literalValue(parseShellUnit(`args $'${literal}'`).script), literal);
    assert.ok(calls <= Math.ceil(length / 1024), `${calls} encode calls for ${length} characters`);
    assert.ok(maximum <= 16_384, `Largest encoding input: ${maximum}`);
  });
}

test("ANSI-C spans preserve Unicode across chunk boundaries and mixed escapes", () => {
  const literal = "a".repeat(4095) + "😀" + "é".repeat(8191) + "😀\ufeff\ud800";
  const source = `args $'${literal}\\nend\\'\\\\\\u00e9\\377\\q' tail`;
  const { script, next } = parseShellUnit(source);
  assert.deepEqual(shellValueBytes(literalValue(script)), Uint8Array.from([
    ...new TextEncoder().encode(literal + "\nend'\\é"), 255, 92, 113,
  ]));
  assert.equal(next, source.length);
});

for (const byteSource of [false, true]) {
  test(`ANSI-C spans preserve opaque bytes and NUL truncation (byteSource=${byteSource})`, () => {
    const literal = "é".repeat(4097);
    for (const nul of [false, true]) {
      const source = `args $'${literal}Xmiddle\\nYend${nul ? "\\0discarded\\'text" : ""}' tail`;
      const values = new Map([
        [source.indexOf("X"), shellValueFromBytes(Uint8Array.of(255, 39, 92))],
        [source.indexOf("Y"), shellValueFromBytes(Uint8Array.of(254, ...(nul ? [0, 253] : [])))],
      ]);
      const { script, next } = parseShellUnit(source, 0, false, new ParseBudget(), undefined, values, byteSource);
      assert.deepEqual(shellValueBytes(literalValue(script)), Uint8Array.from([
        ...(byteSource ? new Uint8Array(literal.length).fill(233) : new TextEncoder().encode(literal)),
        255, 39, 92, ...new TextEncoder().encode("middle\n"), 254,
        ...(nul ? [] : new TextEncoder().encode("end")),
      ]));
      assert.equal(next, source.length);
    }
  });
}

test("ANSI-C NUL escapes truncate values while retaining the closing quote", () => {
  for (const escape of ["\\0", "\\x00", "\\u0000", "\\U00000000"]) {
    const source = `args $'before${escape}after\\'quote' tail`;
    const { script, next } = parseShellUnit(source);
    assert.equal(literalValue(script), "before");
    assert.equal(next, source.length);
  }
});

for (const escape of [String.raw`\x41`, String.raw`\u0041`, String.raw`\U00000041`]) {
  test(`ANSI-C hexadecimal matcher allocations stay bounded: ${escape}`, context => {
    let constructions = 0;
    context.mock.method(globalThis, "RegExp", new Proxy(RegExp, {
      construct(target, args) {
        constructions++;
        return Reflect.construct(target, args);
      },
    }));
    for (const count of [1, 256]) {
      constructions = 0;
      assert.equal(literalValue(parseShellUnit(`args $'${escape.repeat(count)}'`).script), "A".repeat(count));
      assert.ok(constructions <= 3, `${constructions} matcher constructions for ${count} escapes`);
    }
  });
}

for (const [escape, expected] of [
  [String.raw`\x414`, "A4"],
  [String.raw`\u00414`, "A4"],
  [String.raw`\U000000414`, "A4"],
  [String.raw`\x4Z\u41Z\U41Z`, "\x04ZAZAZ"],
  [String.raw`\x\u\U`, String.raw`\x\u\U`],
  [String.raw`\xg\uG\U/`, String.raw`\xg\uG\U/`],
  [String.raw`\x3a\x4A\x5f\x5F`, ":J__"],
  [String.raw`\u00e9\U0001F600`, "é😀"],
] as const) {
  test(`ANSI-C hexadecimal digit widths and boundaries: ${escape}`, () => {
    const source = `args $'${escape}' tail`;
    const { script, next } = parseShellUnit(source);
    assert.equal(literalValue(script), expected);
    assert.equal(next, source.length);
  });
}

test("ANSI-C hexadecimal escapes preserve raw bytes and byte-locale Unicode spellings", () => {
  const source = String.raw`args $'\xff\u00e9\U0001f600\x00discarded' tail`;
  const { script, next } = parseShellUnit(source, 0, true);
  assert.deepEqual(shellValueBytes(literalValue(script)), Uint8Array.from([
    255, ...new TextEncoder().encode(String.raw`\u00E9\U0001F600`),
  ]));
  assert.equal(next, source.length);
});

for (const escape of [String.raw`\uD800`, String.raw`\U00110000`, String.raw`\UFFFFFFFF`]) {
  test(`ANSI-C hexadecimal escapes reject non-scalars: ${escape}`, () => {
    assert.throws(() => parseShellUnit(`args $'${escape}'`), /Unsupported non-scalar ANSI-C Unicode escape/u);
  });
}
