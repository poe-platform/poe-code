import assert from "node:assert/strict";
import { it } from "node:test";
import { subtitleDecoder } from "./subtitle-charset.js";

for (const charset of ["ISO-8859-1", "ISO8859-1", "LATIN1", "latin-1"]) {
  it(`decodes ${charset} bytes without UTF-8 or Windows-1252 reinterpretation`, () => {
    assert.equal([...subtitleDecoder(charset)(Uint8Array.of(0x41, 0xc3, 0xa9, 0x42, 0xdf, 0x80))].join(""), "AÃ©Bß\u0080");
  });
}

it("preserves multibyte characters across decoding checkpoints", () => {
  const text = "A".repeat(1023) + "éß";
  const chunks = [...subtitleDecoder("UTF-8")(Buffer.from(text))];
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), text);
});

it("resets the decoder after an interrupted or invalid packet", () => {
  const decode = subtitleDecoder("UTF-8");
  const pending = decode(Buffer.from("A".repeat(1023) + "é"));
  assert.equal(pending.next().value, "A".repeat(1023));
  pending.return(undefined);
  assert.equal([...decode(Buffer.from("B"))].join(""), "B");
  assert.throws(() => [...decode(Uint8Array.of(0xc3))]);
  assert.equal([...decode(Buffer.from("C"))].join(""), "C");
});
