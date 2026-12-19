import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { encodeAudio } from "@poe-code/media-codecs";
import { amrAst } from "./containers/amr.js";
import { rawAudioAsts } from "./containers/raw-audio.js";

for (const band of ["nb", "wb"] as const) {
  const rate = band === "nb" ? 8000 : 16000;
  const input = readFileSync(new URL(`./fixtures/amr-copy-${band}.amr`, import.meta.url));
  const reference = readFileSync(new URL(`./fixtures/amr-${band}.s16`, import.meta.url));

  it(`decodes standalone AMR-${band} to recorded reference PCM`, () => {
    const doc = amrAst().parse(input);
    const audio = doc.tracks[0]!.decodedAudio;
    assert.ok(audio);
    assert.equal(audio.sampleRate, rate);
    assert.equal(audio.channels, 1);
    assert.equal(audio.channelData[0]!.length, doc.tracks[0]!.samples.length * rate / 50);
    const pcm = Buffer.from(rawAudioAsts().find(plugin => plugin.id === "s16le")!.serialize(doc));
    assert.equal(pcm.length, reference.length);
    for (let offset = 0; offset < pcm.length; offset += 2) {
      assert.ok(Math.abs(pcm.readInt16LE(offset) - reference.readInt16LE(offset)) <= 2, `sample ${offset / 2}`);
    }
  });

  it(`keeps AMR-${band} probing and stream copy independent of PCM memory`, () => {
    const doc = amrAst().parse(input, { decodeAudio: false });
    const limits = { maxMemoryBytes: doc.tracks[0]!.samples.length * 128 };
    assert.equal(doc.tracks[0]!.decodedAudio, undefined);
    assert.deepEqual(Buffer.from(amrAst().serialize(doc, { audioCodec: "copy" })), input);
    assert.throws(() => amrAst().parse(input, { limits }), /maxMemoryBytes/);
    assert.deepEqual(amrAst().parse(input, { limits, decodeAudio: false }), doc);
    assert.deepEqual(amrAst().probe(input, { limits }), amrAst().probe(input));
  });

  for (const count of [257, 1025]) {
    it(`retains full AMR-${band} codec blocks for ${count} input samples`, () => {
      const pcm = Float32Array.from({ length: count }, (_, i) => Math.sin(i * 2 * Math.PI * 440 / rate) / 8);
      const encoded = encodeAudio(`amr_${band}`, rate, [pcm]);
      const bytes = Buffer.concat([Buffer.from(band === "nb" ? "#!AMR\n" : "#!AMR-WB\n"), ...encoded.packets]);
      const doc = amrAst().parse(bytes);
      const audio = doc.tracks[0]!.decodedAudio;
      assert.ok(audio);
      const paddedCount = encoded.packets.length * rate / 50;
      assert.ok(paddedCount >= count);
      assert.equal(audio.channelData[0]!.length, paddedCount);
      assert.equal(doc.durationSeconds, paddedCount / rate);
      assert.ok(audio.channelData[0]!.every(Number.isFinite));
    });
  }
}
