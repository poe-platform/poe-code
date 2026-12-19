import assert from "node:assert/strict";
import { it } from "node:test";
import cases from "./fixtures/nistsphere-repeat.json" with { type: "json" };
import { nistSphereAst } from "./containers/nistsphere.js";
import { MediaBudgetTracker } from "./types.js";

function sphere(metadata: string, order = "01") {
  const fields = `channel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\n${metadata}end_head\n`;
  const offset = Math.ceil((16 + fields.length) / 1024) * 1024;
  const bytes = Buffer.alloc(offset + 200);
  bytes.fill(32, 0, offset);
  bytes.write(`NIST_1A\n${String(offset).padStart(7)}\n${fields}`);
  for (let i = 0; i < 100; i++) {
    if (order === "01") bytes.writeInt16LE(i - 50, offset + i * 2);
    else bytes.writeInt16BE(i - 50, offset + i * 2);
  }
  return bytes;
}

for (const order of ["01", "10"]) {
  it(`appends NIST metadata with the last key spelling and preserves PCM ${order}`, () => {
    const bytes = sphere("speaker -s3 Kay\nroom -i 5\nSPEAKER -s3 Bob\nspeaker -s3 Ada\nROOM -r 2.5\n", order);
    const ast = nistSphereAst();
    const doc = ast.parse(bytes);
    assert.deepEqual(doc.metadata.custom, { speaker: "KayBobAda", ROOM: "52.5" });
    assert.deepEqual(ast.probe(bytes).format.tags, doc.metadata.custom);
    assert.deepEqual(Array.from(doc.tracks[0]!.decodedAudio!.channelData[0]!),
      Array.from({ length: 100 }, (_, i) => (i - 50) / 32768));
    assert.equal(ast.probe(bytes).streams[0]!.codec_name, order === "01" ? "pcm_s16le" : "pcm_s16be");
  });
}

it("tokenizes each repeated probe value before appending while preserving full parsed values", () => {
  const bytes = sphere("speaker -s8 Jo Smith\nSPEAKER -s7 Kay Doe\n");
  const ast = nistSphereAst();
  assert.deepEqual(ast.parse(bytes).metadata.custom, { SPEAKER: "Jo SmithKay Doe" });
  assert.deepEqual(ast.probe(bytes).format.tags, { SPEAKER: "JoKay" });
});

it("accumulates many NIST fields within header memory and CPU limits", (t) => {
  const bytes = sphere("speaker -s3 Kay\nSPEAKER -s3 Bob\n".repeat(1000));
  const ast = nistSphereAst();
  assert.deepEqual(ast.probe(bytes).format.tags, { SPEAKER: "KayBob".repeat(1000) });
  assert.throws(() => ast.probe(bytes, { limits: { maxMemoryBytes: 1024 } }), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker({ maxCpuMs: 1 });
  t.mock.method(Date, "now", () => budget.startTimeMs + 2);
  assert.throws(() => ast.probe(bytes, { budget }), /maxCpuMs/);
});

// Recorded FFprobe WASM 5.1.4 tags for mono PCM16 at 8 kHz.
for (const { name, fields, expected } of cases) for (const order of ["01", "10"]) {
  it(`matches recorded NIST metadata for ${name}, byte order ${order}`, () => {
    const bytes = sphere(fields, order);
    assert.deepEqual(nistSphereAst().probe(bytes).format.tags, expected);
  });
}
