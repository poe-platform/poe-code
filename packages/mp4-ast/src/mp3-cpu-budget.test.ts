import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { mp3Ast, parseWav } from "./containers/adapters.js";
import { decodeMp3Track } from "./mp3.js";
import { MediaBudgetTracker } from "./types.js";

for (const stage of ["before encoding", "between frames"] as const) {
  it(`passes the shared MP3 CPU budget through ${stage}`, t => {
    const doc = parseWav(encodeWav({ sampleRate: 44100, channels: [Float64Array.from({ length: 11025 },
      (_, i) => 0.4 * Math.sin(i * 0.1))] }));
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const budget = new MediaBudgetTracker({ maxCpuMs: 0 });
    const pcm = doc.tracks[0]!.decodedAudio!.channelData[0]!;
    const subarray = pcm.subarray.bind(pcm);
    let frames = 0;
    t.mock.method(pcm, "subarray", (...args: Parameters<typeof pcm.subarray>) => {
      frames++;
      now = 1;
      return subarray(...args);
    });
    if (stage === "before encoding") now = 1;
    assert.throws(() => mp3Ast().serialize(doc, { audioBitrate: 192000, budget }), { limitName: "maxCpuMs" });
    assert.equal(frames, stage === "before encoding" ? 0 : 1);
    t.mock.restoreAll();
    const plugin = mp3Ast();
    const output = plugin.serialize(doc, { audioBitrate: 192000, limits: { maxCpuMs: 1000 } });
    const audio = decodeMp3Track(plugin.parse(output).tracks[0]!);
    assert.equal(audio.channelData[0]!.length, 11025);
    assert.ok(audio.channelData[0]!.some(value => Math.abs(value) > 0.1));
  });
}

it("applies MP3 CPU limits when the serializer creates its own budget", t => {
  const doc = parseWav(encodeWav({ sampleRate: 44100, channels: [new Float64Array(11025)] }));
  let now = 0;
  t.mock.method(Date, "now", () => now++);
  assert.throws(() => mp3Ast().serialize(doc, { limits: { maxCpuMs: 0 } }), { limitName: "maxCpuMs" });
});

for (const audioCodec of ["libmp3lame", "copy"]) {
  it(`checks CPU time after assembling ${audioCodec} output`, t => {
    const plugin = mp3Ast();
    const wav = parseWav(encodeWav({ sampleRate: 44100, channels: [new Float64Array(11025)] }));
    const doc = audioCodec === "copy" ? plugin.parse(plugin.serialize(wav)) : wav;
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const budget = new MediaBudgetTracker({ maxCpuMs: 0 });
    const set = Uint8Array.prototype.set;
    t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, ...args: Parameters<typeof set>) {
      const [bytes] = args;
      // Xing metadata is assembled after the codec has returned its packets.
      if (bytes.length === 4 && bytes[0] === 88 && bytes[1] === 105 && bytes[2] === 110 && bytes[3] === 103) now = 1;
      return set.apply(this, args);
    });
    assert.throws(() => plugin.serialize(doc, { audioCodec, budget }), { limitName: "maxCpuMs" });
    assert.equal(now, 1);
  });
}
