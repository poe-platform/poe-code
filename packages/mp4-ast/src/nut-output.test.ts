import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { nutAst } from "./containers/nut.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const raw = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
const pcm = Uint8Array.from({ length: 24000 }, (_, i) => i % 256);
const doc = raw.parse(pcm, { sampleRate: 8000, channels: 2, decodeAudio: false });

it("writes NUT PCM copy without decoding, including multiple syncpoints", () => {
  const ast = nutAst();
  assert.equal(ast.canMux, true);
  const bytes = ast.serialize(doc, { audioCodec: "copy" });
  // Captured before replacing the TypeScript CRC loops with shared Rust.
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "d8689e03ca821fba13ca2ed460d24c423a36f9f021a2f0d21f75b36e1eab184f");
  const result = ast.parse(bytes, { decodeAudio: false });
  assert.equal(result.tracks[0]!.codecDescriptions[0]!.codecName, "pcm_s16le");
  assert.equal(result.durationSeconds, doc.durationSeconds);
  assert.deepEqual(Buffer.concat(result.tracks[0]!.samples.map(sample => sample.data)), Buffer.from(pcm));
  assert.equal(ast.probe(bytes).streams[0]!.channels, 2);
});

it("bounds NUT output and rejects unsupported streams", () => {
  assert.throws(() => nutAst().serialize(doc, { audioCodec: "copy", budget: new MediaBudgetTracker({ maxOutputBytes: 100 }) }), /limit/i);
  assert.throws(() => nutAst().serialize({ ...doc, tracks: [] }), /audio/);
  assert.throws(() => nutAst().serialize(doc, { audioCodec: "aac" }), /Unsupported NUT/);
});

it("rejects damaged NUT frame checksums before accepting PCM packets", () => {
  const ast = nutAst();
  const bytes = ast.serialize(doc, { audioCodec: "copy" });
  const samples = ast.parse(bytes, { decodeAudio: false }).tracks[0]!.samples;
  for (const sample of samples) {
    const damaged = bytes.slice();
    damaged[sample.offset! - 1] = damaged[sample.offset! - 1]! ^ 1;
    assert.throws(() => ast.parse(damaged, { decodeAudio: false }), /Invalid NUT frame checksum/);
  }
});

it("checks large NUT headers in bounded CPU intervals and rejects both CRC fields", () => {
  const ast = nutAst();
  const original = ast.serialize(doc, { audioCodec: "copy" });
  // Independent zlib vectors with bit-reversed input/register; a 65537-byte index.
  const header = Buffer.from("4e58dd672f23e64e84800597ed46f8", "hex");
  const payload = Uint8Array.from({ length: 65537 }, (_, i) => i * 197 + 11);
  const extended = Buffer.concat([original, header, payload, Buffer.from("e88c5305", "hex")]);
  const budget = new MediaBudgetTracker();
  let checkpoints = 0;
  budget.checkCpu = () => { checkpoints++; };
  ast.parse(original, { decodeAudio: false, budget });
  const baseline = checkpoints;
  checkpoints = 0;
  assert.equal(ast.parse(extended, { decodeAudio: false, budget }).durationSeconds, doc.durationSeconds);
  assert.ok(checkpoints > baseline + 4);
  const expired = new Error("CPU budget expired while checking an index");
  checkpoints = 0;
  budget.checkCpu = () => { if (++checkpoints > baseline + 4) throw expired; };
  assert.throws(() => ast.parse(extended, { decodeAudio: false, budget }), error => error === expired);
  for (const offset of [original.length + header.length - 1, extended.length - 1]) {
    const damaged = Buffer.from(extended);
    damaged[offset] = damaged[offset]! ^ 1;
    assert.throws(() => ast.parse(damaged, { decodeAudio: false }), /Invalid NUT header checksum/);
  }
});
