import assert from "node:assert/strict";
import { it } from "node:test";
import { auAst } from "./containers/au.js";
import cases from "./fixtures/au-tags-omission.json" with { type: "json" };

const plain = Buffer.from("2e736e6400000020000000080000000300001f400000000100000000000000000064ff38012cfe70", "hex");

it("omits absent AU tags while retaining input byte limits", () => {
  const ast = auAst();
  assert.equal(Object.hasOwn(ast.probe(plain).format, "tags"), false);
  assert.throws(() => ast.probe(plain, { limits: { maxInputBytes: plain.length - 1 } }), /limit/i);
});

it("retains a recognized AU tag with an empty value", () => {
  const bytes = Buffer.from(plain);
  bytes.set(Buffer.from("Title=\0"), 24);
  assert.deepEqual(auAst().probe(bytes).format.tags, { title: "" });
});

// FFprobe WASM 5.1.4 recordings: 100 silent mono PCM samples.
for (const { name, header, expected } of cases) for (const sampleRate of [8000, 44100]) {
  it(`matches AU tags for ${name} at ${sampleRate} Hz`, () => {
    const bytes = Buffer.from(header + "00".repeat(200), "hex");
    bytes.writeUInt32BE(sampleRate, 16);
    assert.deepEqual(auAst().probe(bytes).format.tags, expected.format.tags);
  });
}
