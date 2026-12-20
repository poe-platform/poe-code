import assert from "node:assert/strict";
import { it } from "node:test";
import { vocAst } from "./containers/voc.js";
import { MediaBudgetTracker } from "./types.js";

// FFprobe 5.1.4 recordings, with FFmpeg n7.1 duration field names.
const cases = [
  { name: "type 1", codec: "pcm_u8", hex: "437265617469766520566f6963652046696c651a1a0014011f11011200008300000102030405060708090a0b0c0d0e0f010a00009c00202122232425262700", samples: [16, 8], positions: [32, 54] },
  { name: "type 9", codec: "pcm_s16le", hex: "437265617469766520566f6963652046696c651a1a0014011f11091c0000401f00001001040000000000000102030405060708090a0b0c0d0e0f09140000803e00001001040000000000202122232425262700", samples: [8, 4], positions: [42, 74] }
];

for (const fixture of cases) {
  const input = Buffer.from(fixture.hex, "hex");
  it(`retains the initial VOC sample rate when probing later ${fixture.name} headers`, () => {
    const result = vocAst().probe(input, { showPackets: true, showFrames: true });
    assert.equal(result.streams[0]!.sample_rate, "8000");
    assert.equal(result.streams[0]!.time_base, "1/8000");
    assert.equal(result.streams[0]!.codec_name, fixture.codec);
    assert.deepEqual(result.frames?.map(frame => frame.duration), fixture.samples);
    assert.ok(result.frames?.every(frame => !("pkt_duration" in frame)));
    assert.deepEqual(Array.from(result.packets ?? []).map(({ pts, duration, size, pos }) => ({ pts, duration, size, pos })),
      fixture.samples.map((duration, index) => ({ pts: index ? fixture.samples[0] : 0, duration, size: String(index ? 8 : 16), pos: String(fixture.positions[index]) })));
    assert.deepEqual(Array.from(result.frames ?? []).map(({ pts, nb_samples, pkt_pos, pkt_size }) => ({ pts, nb_samples, pkt_pos, pkt_size })),
      fixture.samples.map((nb_samples, index) => ({ pts: index ? fixture.samples[0] : 0, nb_samples, pkt_pos: String(fixture.positions[index]), pkt_size: String(index ? 8 : 16) })));
  });

  it(`still rejects ${fixture.name} sample rate changes for decoding and copying`, () => {
    for (const decodeAudio of [true, false]) {
      assert.throws(() => vocAst().parse(input, { decodeAudio }), /Changing VOC audio format/);
    }
  });

  it(`bounds ${fixture.name} probing and checks cancellation during packet iteration`, () => {
    assert.throws(() => vocAst().probe(input.subarray(0, -2)), /Truncated VOC block/);
    assert.throws(() => vocAst().probe(input, { limits: { maxSamplesPerTrack: 1 } }), /maxSamplesPerTrack/);
    assert.throws(() => vocAst().probe(input, { limits: { maxInputBytes: input.length - 1 } }), /maxInputBytes/);
    assert.throws(() => vocAst().probe(input, { limits: { maxMemoryBytes: 1 } }), /maxMemoryBytes/);
    const budget = new MediaBudgetTracker();
    const reason = new Error("cancel VOC iteration");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw reason; };
    assert.throws(() => vocAst().probe(input, { budget }), error => error === reason);
    assert.equal(checks, 4);
  });
}

it("still rejects channel and codec changes while probing VOC", () => {
  const input = Buffer.from(cases[1]!.hex, "hex");
  input[67] = 2;
  assert.throws(() => vocAst().probe(input), /Changing VOC audio format/);
  input[67] = 1;
  input[66] = 8;
  input[68] = 0;
  assert.throws(() => vocAst().probe(input), /Changing VOC audio format/);
});
