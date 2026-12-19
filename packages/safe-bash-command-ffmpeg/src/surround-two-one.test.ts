import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import reference from "./fixtures/surround-two-one.json" with { type: "json" };
import { Volume } from "memfs";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { surroundAudio } from "./audio-surround.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(filter: string, frames = 257, graph = false, format = "s16le", inputLayout = "2.1") {
  const input = Buffer.alloc(frames * 6);
  for (let i = 0; i < frames; i++) for (let c = 0; c < 3; c++) {
    input.writeInt16LE(Math.round(4500 * Math.sin(i * (0.17 + c * 0.013) + c * 0.3)), (i * 3 + c) * 2);
  }
  const fs = Volume.fromJSON({ "/in": input, "/out": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "3", "-channel_layout", inputLayout, "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", format, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, fs);
  return { result, stderr, output: fs.readFileSync("/out") as Buffer };
}

// Recorded native FFmpeg 7.0.2 PCM16LE, including the 257-frame admission witness.
for (const [layout, channels, hash] of [
  ["stereo", 2, "2e742b444e83876cba35f861c74d272cd78e19f99f7dcfb5d1fd11790abf269d"],
  ["quad", 4, "b8894b8c1da4a3ed960d6dbce45ed6a2d3f1eecf06d9b8fae186a91829346bbd"],
  ["5.1", 6, "33a02af16c152ee8915374e6e5f64985105bdd8d8a381598b0ced3a6a6f68bb9"],
  ["5.1(side)", 6, "fb1941d7edb76d214316c57dcbb2c2ecbc725027d05e7e62c3fff10c1bb2e457"],
  ["7.1", 8, "3e21f25c38d4c8bce748e48ba9a074c91295616cb7d36f73216dbefb99f67c4d"]
] as const) {
  it(`surround 2.1 to ${layout} matches native speaker order and all 257 frames`, async () => {
    const { result, stderr, output } = await run(`surround=chl_in=2.1:chl_out=${layout}`);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, 257 * channels * 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

for (const { options, samples } of reference.cases) {
  it(`surround 2.1 retains native LFE through overlapping windows (${options})`, async () => {
    const { result, stderr, output } = await run(`surround=chl_in=2.1:chl_out=7.1:${options}`, 1537);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, 1537 * 8 * 2);
    // Float transform implementations can straddle a PCM16 rounding boundary.
    for (const [index, frame] of reference.positions.entries()) for (let c = 0; c < 8; c++) {
      assert.ok(Math.abs(output.readInt16LE((frame * 8 + c) * 2) - samples[index]![c]!) <= 1,
        `frame ${frame}, channel ${c}`);
    }
    assert.ok(Array.from({ length: 1537 }, (_, i) => output.readInt16LE((i * 8 + 3) * 2)).some(sample => sample !== 0));
  });
}

it("surround keeps input LFE separate from front channels and generated-bass options", async () => {
  const filter = "surround=chl_in=2.1:chl_out=7.1:win_size=1024";
  const baseline = await run(filter, 1537);
  const mutedFront = await run(`${filter}:fl_in=0:fr_in=0:lfe=0:lfe_mode=sub:allx=2:ally=2`, 1537);
  assert.equal(baseline.result.exitCode, 0, baseline.stderr);
  assert.equal(mutedFront.result.exitCode, 0, mutedFront.stderr);
  for (let i = 0; i < 1537; i++) for (let c = 0; c < 8; c++) {
    const offset = (i * 8 + c) * 2;
    assert.equal(mutedFront.output.readInt16LE(offset), c === 3 ? baseline.output.readInt16LE(offset) : 0);
  }
});

it("surround 2.1 aliases retain WAV metadata through a filter graph", async () => {
  const canonical = await run("surround=chl_in=2.1:chl_out=7.1:win_size=1024", 1537, false, "wav");
  assert.equal(canonical.result.exitCode, 0, canonical.stderr);
  for (const layout of ["FL+FR+LFE", "0xb"]) {
    const { result, stderr, output } = await run(`surround=chl_in=${layout}:chl_out=7.1:win_size=1024`, 1537, true, "wav");
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, canonical.output);
    const audio = parseWav(output).tracks[0]!.decodedAudio!;
    assert.equal(audio.channelMask, 0x63f);
    assert.equal(audio.channels, 8);
    assert.equal(audio.channelData[0]!.length, 1537);
  }
});

it("surround does not interpret a front center channel as input LFE", async () => {
  const { result, stderr, output } = await run("surround=chl_in=2.1:chl_out=7.1", 257, false, "s16le", "3.0");
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("surround"), stderr);
  assert.equal(output.toString(), "keep");
});

it("surround accounts for all three input transforms before allocating them", async () => {
  const channels = Array.from({ length: 3 }, () => new Float32Array(32));
  const bytes = 32 * 8 * 4 + 1024 * (8 * 4 + 8 * 8 + 4) + (1024 / 4 + 1) * 4;
  const filter = "surround=chl_in=2.1:chl_out=7.1:win_size=1024";
  await assert.rejects(surroundAudio(channels, 8000, filter,
    new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })), /maxMemoryBytes/);
  await surroundAudio(channels, 8000, filter, new MediaBudgetTracker({ maxMemoryBytes: bytes }));
});
