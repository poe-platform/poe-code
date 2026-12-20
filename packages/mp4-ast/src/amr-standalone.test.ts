import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { encodeAudio } from "@poe-code/media-codecs";
import { mp4Ast } from "./mp4.js";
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

  it(`reports physical packet positions for standalone AMR-${band} frames`, () => {
    const expected = band === "nb" ? ["6", "38", "70", "102", "134", "166", "198"]
      : ["9", "70", "131", "192", "253", "314"];
    const probe = amrAst().probe(input, { showFrames: true, showPackets: true,
      limits: { maxMemoryBytes: expected.length * 128 } });
    assert.deepEqual(probe.frames!.map(frame => frame.pkt_pos), expected);
    assert.deepEqual(probe.packets!.map(packet => packet.pos), expected);
  });

  for (const container of ["amr", "3gp"] as const) {
    it(`uses FFmpeg 7 frame duration keys for AMR-${band} in ${container}`, () => {
      const bytes = container === "amr" ? input
        : readFileSync(new URL(`./fixtures/amr-copy-${band}.3gp`, import.meta.url));
      const probe = (container === "amr" ? amrAst() : mp4Ast()).probe(bytes, {
        showFrames: true, showPackets: true,
        ...(container === "amr" ? { limits: { maxMemoryBytes: (band === "nb" ? 7 : 6) * 128 } } : {})
      });
      assert.equal(probe.frames!.length, band === "nb" ? 7 : 6);
      for (const frame of probe.frames!) {
        assert.equal(frame.duration, rate / 50);
        assert.equal(frame.duration_time, "0.020000");
        assert.equal(Object.hasOwn(frame, "pkt_duration"), false);
        assert.equal(Object.hasOwn(frame, "pkt_duration_time"), false);
      }
      for (const packet of probe.packets!) {
        assert.equal(packet.duration, rate / 50);
        assert.equal(packet.duration_time, "0.020000");
      }
    });
  }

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
