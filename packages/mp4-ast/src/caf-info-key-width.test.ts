import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";
import cases from "./fixtures/caf-info-key-width.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 results: 100 mono PCM samples at 8 kHz.
for (const { name, inputHex, expected } of cases) {
  it(`limits CAF info keys to 31 bytes without shifting values: ${name}`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    assert.deepEqual(cafAst().probe(bytes).format.tags, expected.format.tags);
  });
}
