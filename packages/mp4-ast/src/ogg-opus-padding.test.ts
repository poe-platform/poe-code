import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";
import { concatBytes } from "./binary.js";
import { probeMp4, serializeMp4, sliceMp4 } from "./mp4.js";

const ogg = allMediaAsts().find(plugin => plugin.id === "ogg")!;
const source = ogg.parse(readFileSync(new URL("./fixtures/tone-opus.ogg", import.meta.url)), { decodeAudio: false });

function opusTrack(preSkip = 312, padding = 520, count = 3) {
  const track = source.tracks[0]!;
  const extraData = track.codecDescriptions[0]!.extraData!.slice();
  const head = new DataView(extraData.buffer, extraData.byteOffset, extraData.byteLength);
  head.setUint16(10, preSkip, true);
  // Opus input-rate metadata does not change its 48 kHz granule clock.
  head.setUint32(12, 24000, true);
  return { ...track, codecDescriptions: [{ ...track.codecDescriptions[0]!, extraData }],
    samples: Array.from({ length: count }, (_, index) => ({
      data: new Uint8Array([0xf8, 0xff, 0xfe]), size: 3, duration: 960,
      pts: index * 960 - preSkip, dts: index * 960 - preSkip, cts: 0,
      isKeyframe: true, sampleDescriptionIndex: 1,
      ...(index === count - 1 && padding ? { discardPaddingNs: Math.round(padding * 1e9 / 48000) } : {})
    })) };
}

for (const [preSkip, padding, count] of [[312, 520, 3], [312, 0, 3], [0, 0, 3], [312, 520, 1]] as const) {
  it(`publishes Opus packet skip metadata for ${preSkip} priming / ${padding} padding / ${count} packets`, () => {
    const bytes = ogg.serialize({ ...source, tracks: [opusTrack(preSkip, padding, count)] }, { audioCodec: "copy" });
    const result = ogg.probe(bytes, { showPackets: true, showFrames: false });
    assert.equal(result.streams[0]!.time_base, "1/48000");
    assert.equal(result.packets!.length, count);
    for (const [index, packet] of result.packets!.entries()) {
      const skip = index === 0 ? preSkip : 0, discard = index === count - 1 ? padding : 0;
      assert.equal(packet.pts, index === 0 ? -preSkip : index * 960 - preSkip);
      assert.equal(packet.dts, packet.pts);
      assert.equal(packet.duration, 960 - discard);
      assert.equal(packet.duration_time, ((960 - discard) / 48000).toFixed(6));
      assert.equal(packet.size, "3");
      assert.deepEqual(packet.side_data_list, skip || discard ? [{ side_data_type: "Skip Samples",
        skip_samples: skip, discard_padding: discard, skip_reason: 0, discard_reason: 0 }] : undefined);
    }
  });
}

it("keeps priming and final padding independent for simultaneous Opus streams", () => {
  const bytes = ogg.serialize({ ...source, tracks: [opusTrack(), opusTrack(120, 0)] }, { audioCodec: "copy" });
  const result = ogg.probe(bytes, { showPackets: true });
  assert.equal(result.streams.length, 2);
  for (const [streamIndex, preSkip, padding] of [[0, 312, 520], [1, 120, 0]] as const) {
    const packets = result.packets!.filter(packet => packet.stream_index === streamIndex);
    assert.equal(packets.length, 3);
    assert.deepEqual(packets.map(packet => packet.side_data_list?.[0]), [
      { side_data_type: "Skip Samples", skip_samples: preSkip, discard_padding: 0, skip_reason: 0, discard_reason: 0 },
      undefined,
      ...(padding ? [{ side_data_type: "Skip Samples", skip_samples: 0, discard_padding: padding, skip_reason: 0, discard_reason: 0 }] : [undefined])
    ]);
  }
});

it("restarts priming at each compatible chained link, including a link with no final padding", () => {
  const bytes = concatBytes([0, 520].map((padding, index) =>
    ogg.serialize({ ...source, tracks: [opusTrack(312, padding)] }, { audioCodec: "copy", serialOffset: index + 1 })));
  const result = ogg.probe(bytes, { showPackets: true });
  assert.equal(result.streams.length, 1);
  assert.deepEqual(result.packets!.map(packet => packet.side_data_list?.[0]), [
    { side_data_type: "Skip Samples", skip_samples: 312, discard_padding: 0, skip_reason: 0, discard_reason: 0 },
    undefined, undefined,
    { side_data_type: "Skip Samples", skip_samples: 312, discard_padding: 0, skip_reason: 0, discard_reason: 0 },
    undefined,
    { side_data_type: "Skip Samples", skip_samples: 0, discard_padding: 520, skip_reason: 0, discard_reason: 0 }
  ]);
});

it("does not count Ogg codec delay twice when selecting copied audio", () => {
  const bytes = ogg.serialize({ ...source, tracks: [opusTrack()] }, { audioCodec: "copy", pageDuration: 20000 });
  const doc = ogg.parse(bytes, { decodeAudio: false });
  const sliced = sliceMp4(doc, { startSeconds: 0.01, durationSeconds: 0.004, copyAudio: true });
  assert.equal(sliced.tracks[0]!.samples.length, 2);
});

it("preserves MP4 remux timing when chained Opus packets expose priming", () => {
  const bytes = concatBytes([1, 2].map(serialOffset =>
    ogg.serialize(source, { audioCodec: "copy", serialOffset })));
  const doc = ogg.parse(bytes, { decodeAudio: false });
  const result = probeMp4(serializeMp4(doc), { showPackets: true });
  assert.equal(result.streams[0]!.duration_ts, 72000);
  assert.equal(result.packets!.length, 76);
  assert.equal(result.packets![0]!.pts, -312);
  assert.equal(result.packets!.at(-1)!.pts, 71520);
  assert.equal(result.packets!.at(-1)!.duration, 792);
});

it("preserves retained Ogg fixture packet timing, sizes and positions", () => {
  const bytes = readFileSync(new URL("./fixtures/tone-opus.ogg", import.meta.url));
  const packets = ogg.probe(bytes, { showPackets: true }).packets!;
  assert.equal(packets.length, 38);
  for (const [index, packet] of packets.entries()) {
    assert.equal(packet.pts, index * 960 - 312);
    assert.equal(packet.dts, packet.pts);
    assert.equal(packet.duration, index === 37 ? 792 : 960);
    assert.equal(packet.pos, "152");
    assert.deepEqual(packet.side_data_list, index === 0 || index === 37 ? [{
      side_data_type: "Skip Samples", skip_samples: index === 0 ? 312 : 0,
      discard_padding: index === 37 ? 168 : 0, skip_reason: 0, discard_reason: 0
    }] : undefined);
  }
  assert.equal(packets[0]!.size, "307");
  assert.equal(packets.at(-1)!.size, "317");
});
