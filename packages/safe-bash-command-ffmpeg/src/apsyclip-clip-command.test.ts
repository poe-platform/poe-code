import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { psychoacousticClip } from "./audio-apsyclip.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 WASM recordings agree byte-for-byte with the n7.0.2 quiet-input
// model: three hops of delay followed by the current output gain, with no clipping.
for (const [sampleRate, channels, action, hash] of [
  [8000, 1, "clip", "0cc47b4930b4629cc520f08abc58ada6b6fa505c182ad00fc2065c7f0f20fa47"],
  [8000, 1, "level_out", "83c2021734b6e23ae1ca2dd4eec7e139d434f5a19acf9b5362903fb3b7e03d99"],
  [8000, 1, "diff", "bf04a4e2dd69ca32e3b1bd1a3c64481d7f6930096b552d49d175eec8768d1c43"],
  [8000, 2, "clip", "007fe784aa76a45c9c494c018002e2b5db793512ae6119f0908d9a04de500620"],
  [8000, 2, "level_out", "2b2206fd91d4759541b92ceac1cb80352deff8d6af34f66218393fe9f2e19ebe"],
  [8000, 2, "diff", "5b30d76f6613b7c67061f01a48a74c4f2da62e292f7cf31ffbd72b44058f42a8"],
  [96000, 1, "clip", "c49e7baf84b4cc6530b8fef2fa3c305fb32c7a19148230176b42f0528e25c5d5"],
  [96000, 1, "level_out", "6cd265d92a4e017c88b260fd1fcf4b6ff03174e72f2c032f93c66ea5b49bf91d"],
  [96000, 1, "diff", "dcf9a7da7227ad7b51424cf7aa06089961fdba1f28a41b44381c2a10c695392a"],
  [96000, 2, "clip", "9e2151c1cfabdf79969c4190f4360ab11df606cf60ab699c9ca4ba6f6a026de8"],
  [96000, 2, "level_out", "1a0801d266f492d16dd11fa0fef0a8a23c3edba8450a4ecfea7f284d3e9e0d59"],
  [96000, 2, "diff", "25e0ac484cc6574867eed4fdaa06547fdd99076cdbbdcd070fcbd99954e781ff"]
] as const) it(`applies timed ${action} at ${sampleRate} Hz with ${channels} channels`, async () => {
  const hop = sampleRate === 8000 ? 64 : 128;
  const length = 7 * hop + 17;
  const input = Buffer.alloc(length * channels * 2);
  for (let i = 0; i < length; i++) for (let c = 0; c < channels; c++) {
    input.writeInt16LE((i * (c + 3) * 37) % 1023 - 511, (i * channels + c) * 2);
  }
  const fs = Volume.fromJSON({ "/in": input });
  const time = ((2 * hop - 0.25) / sampleRate).toFixed(12);
  const value = action === "clip" ? 0.25 : action === "level_out" ? 0.5 : 1;
  const filter = `asetnsamples=n=${hop}:p=0,asendcmd=c='${time} apsyclip ${action} ${value}',apsyclip=clip=.5:iterations=3${action === "clip" ? ":level=1" : ""}`;
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024, maxSamplesPerTrack: 8192,
    maxInputBytes: 32768, maxOutputBytes: 32768, maxDurationSeconds: 1
  } }), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(sampleRate), "-ac", String(channels),
      "-i", "/in", "-af", filter, "-f", "s16le", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(chunk) { errors.push(chunk); } }
  }, fs);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const output = fs.readFileSync("/out") as Buffer;
  assert.equal(output.length, input.length);
  assert.equal(createHash("sha256").update(output).digest("hex"), hash);
});

it("applies clip commands to peak processing and ignores invalid updates", async () => {
  const channels = [1, -0.75].map(scale => Float32Array.from({ length: 529 }, (_, i) => scale * Math.sin(i * 0.31)));
  const expected = await psychoacousticClip(channels, 8000, "apsyclip=clip=0.25:iterations=3:diff=1", [], new MediaBudgetTracker());
  const actual = await psychoacousticClip(channels, 8000, "apsyclip=clip=0.5:iterations=3:diff=1", [], new MediaBudgetTracker(), undefined, [
    { sample: 0, action: "clip", expression: "0.25" },
    ...["0", "-1", "1.01", "NaN", "Infinity", ""].map(expression => ({ sample: 128, action: "clip", expression }))
  ]);
  assert.ok(expected.channels[0]!.some(value => Math.abs(value) > 0.01));
  assert.deepEqual(actual.channels, expected.channels);
});

it("preserves delayed stereo samples when clip changes during bypass and at a later hop", async () => {
  const hop = 64;
  const channels = [1, -0.75].map(scale => Float32Array.from({ length: hop * 8 + 17 }, (_, i) => scale * ((i * 111) % 1023 - 511) / 32768));
  const actual = await psychoacousticClip(channels, 8000,
    "apsyclip=clip=0.5:iterations=3:level=1:enable=not(eq(n,4))", [], new MediaBudgetTracker(), undefined, [
      { sample: hop * 4, action: "clip", expression: "0.25" },
      { sample: hop * 6 + 1, action: "clip", expression: "0.125" }
    ]);
  for (const [c, channel] of channels.entries()) for (let i = 0; i < channel.length; i++) {
    const gain = i >= hop * 7 ? 8 : i >= hop * 5 ? 4 : i >= hop * 4 ? 1 : 2;
    assert.equal(actual.channels[c]![i], (channel[i - hop * 3] ?? 0) * gain, `channel ${c}, sample ${i}`);
  }
});
