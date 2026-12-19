import assert from "node:assert/strict";
import { it } from "node:test";
import { auAst } from "./containers/au.js";

// Recorded FFprobe WASM 5.1.4 format_tags results, matching FFmpeg n7.0.2 au.c.
for (const sampleRate of [8000, 44100]) {
  for (const [annotation, tags] of [
    ["TitLE=Mélodie\nArtIST=Kay\0", { title: "Mélodie", artist: "Kay" }],
    ["album=A=B\0", { album: "A=B" }],
    ["title=T\n\nartist=Kay\nalbum=B\0", { title: "T", album: "B" }],
    ["Label\ntitle=Example\nartist=Kay\0", { artist: "Kay" }],
    ["title=One\r\nartist=Two\0", { title: "One\r", artist: "Two" }]
  ] as const) {
    it(`reads AU annotation ${JSON.stringify(annotation)} at ${sampleRate} Hz`, () => {
      const bytes = Buffer.alloc(24 + Buffer.byteLength(annotation) + 200);
      [0x2e736e64, bytes.length - 200, 200, 3, sampleRate, 1].forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
      bytes.write(annotation, 24);
      assert.deepEqual(auAst().probe(bytes).format.tags, tags);
      assert.throws(() => auAst().probe(bytes, { limits: { maxInputBytes: bytes.length - 1 } }), /maxInputBytes/);
    });
  }
}

for (const [annotation, tags] of [
  ["title=First\0artist=Ignored\n", { title: "First" }],
  ["title=First\nartist=Unterminated", { title: "First" }],
  ["title=First\nartist=Last\n", { title: "First", artist: "Last" }]
] as const) {
  it(`bounds AU annotation parsing for ${JSON.stringify(annotation)}`, () => {
    const bytes = Buffer.alloc(24 + Buffer.byteLength(annotation) + 2);
    [0x2e736e64, bytes.length - 2, 2, 3, 8000, 1].forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
    bytes.write(annotation, 24);
    assert.deepEqual(auAst().probe(bytes).format.tags, tags);
  });
}
