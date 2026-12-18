import assert from "node:assert/strict";
import { test } from "node:test";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { hereDocumentWords, parseShellInputUnit, parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";

for (const [redirect, input, body, endLine] of [
  ["<<'END'", "é😀\\$value\nENDsuffix\nEND", "é😀\\$value\nENDsuffix\n", 4],
  ["<<-'END'", "\t\té\\\n\t$value\n\tEND", "é\\\n$value\n", 4],
  ["<<-END", "\tfirst\\\n\tsecond\\\\\nE\\\nND", "first\tsecond\\\\\n", 5],
  ["<<END", "a\\x\\\\b\nEND", "a\\x\\\\b\n", 3],
  ["<<'END'", "last\\", "last\\\n", 2],
  ["<<END", "last\\", "last\\\n", 2],
] as const) {
  test(`here-document spans preserve content and line accounting: ${JSON.stringify([redirect, input])}`, () => {
    const source = `pass ${redirect}\n${input}`;
    const { script, next } = parseShellUnit(source);
    const document = script.lists[0]!.pipelines[0]!.commands[0]!.redirects[0]!.document!;
    assert.equal(document.body, body);
    assert.equal(document.endLine, endLine);
    assert.equal(next, source.length);
    assert.equal(script.warnings?.length ?? 0, input === "last\\" ? 1 : 0);
  });
}

for (const quoted of [false, true]) {
  test(`here-document spans preserve opaque byte offsets (quoted=${quoted})`, () => {
    const prefix = "a".repeat(64);
    const source = `pass <<-${quoted ? "'END'" : "END"}\n\t${prefix}X\\\n\tmiddle\\Y Z\n\tEND\nsay after\n`;
    const values = new Map(["X", "Y", "Z"].map((marker, index) => [source.indexOf(marker), shellValueFromBytes(Uint8Array.of(255 - index))]));
    const { script, next } = parseShellUnit(source, 0, false, new ParseBudget(), undefined, values);
    const document = script.lists[0]!.pipelines[0]!.commands[0]!.redirects[0]!.document!;
    const bytes = [...hereDocumentWords(document, 1, false, [])].flatMap(word => word.parts.flatMap(part => {
      assert.equal(part.kind, "text");
      if (part.kind !== "text") throw new Error("Expected literal document text");
      return [...shellValueBytes(part.byteValue ?? part.value)];
    }));
    assert.deepEqual(bytes, [
      ...new TextEncoder().encode(prefix), 255,
      ...new TextEncoder().encode(quoted ? "\\\nmiddle\\" : "\tmiddle\\"),
      254, 32, 253, 10,
    ]);
    assert.equal(document.endLine, 4);
    assert.equal(source.slice(next), "say after\n");
  });
}

test("here-document spans retain pending documents and incomplete input", () => {
  const source = "pass <<'A' <<-B\none\nA\n\ttwo\\\njoined\n\tB\nsay after\n";
  const { script, next } = parseShellUnit(source);
  const documents = script.lists[0]!.pipelines[0]!.commands[0]!.redirects.map(redirect => redirect.document!);
  assert.deepEqual(documents.map(({ body, endLine }) => ({ body, endLine })), [
    { body: "one\n", endLine: 3 },
    { body: "twojoined\n", endLine: 6 },
  ]);
  assert.equal(source.slice(next), "say after\n");
  assert.equal(parseShellInputUnit(source.slice(0, source.indexOf("\tB"))), undefined);
});
