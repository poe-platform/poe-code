import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/netpbm-codec.json" with { type: "json" };

it("detects binary PGM alongside existing Netpbm formats without a filename", () => {
  const registry = createMediaAstRegistry(allMediaAsts());
  for (const { name, inputHex, expected } of cases) {
    const bytes = Buffer.from(inputHex, "hex");
    const plugin = registry.detect(bytes);
    assert.equal(plugin?.id, "image2", name);
    assert.equal(plugin!.probe(bytes).streams[0]!.codec_name, expected.codec_name, name);
  }
});

it("recognizes ASCII PGM including comments after the magic", () => {
  const bytes = Buffer.from("P2\n# grayscale\n2 1\n255\n0 255\n");
  const plugin = createMediaAstRegistry(allMediaAsts()).detect(bytes, "input.bin");
  assert.equal(plugin?.id, "image2");
  assert.equal(plugin!.probe(bytes).streams[0]!.codec_name, "pgm");
});

it("checks only the PGM magic and its required whitespace separator", () => {
  const plugin = image2Ast();
  for (const magic of ["P2", "P5"]) {
    for (const separator of [9, 10, 11, 12, 13, 32]) {
      assert.equal(plugin.detect(Buffer.from([...Buffer.from(magic), separator])), true);
    }
    for (const input of ["", "P", magic, `${magic}0`, `${magic}#`, `${magic}\0`]) {
      assert.equal(plugin.detect(Buffer.from(input)), false, JSON.stringify(input));
    }
  }
});

it("preserves explicit format selection over PGM content", () => {
  const bytes = Buffer.from("P5\n1 1\n255\n\0");
  assert.equal(createMediaAstRegistry(allMediaAsts()).detect(bytes, "input.bin", "wav")?.id, "wav");
});
