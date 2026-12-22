import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { parseRawVideo } from "./rawvideo.js";
import { serializeFrameChecksum } from "./frame-checksum.js";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.concat(["1e49aa11", "3c53a012", "5a5d9613", "78678c14", "96718215", "b47b7816"]
  .map(pixel => Buffer.from(pixel.repeat(256), "hex")));
// Complete report recorded with FFmpeg 7.0.2, including bitexact headers.
const report = `#tb 0: 1/4
#media_type 0: video
#codec_id 0: rawvideo
#dimensions 0: 16x16
#sar 0: 0/1
0,          0,          0,        1,     1024, 0x95fc220f
0,          1,          1,        1,     1024, 0xde9e410f
0,          2,          2,        1,     1024, 0x274f600f
0,          3,          3,        1,     1024, 0x6ff17f0f
0,          4,          4,        1,     1024, 0xb8939e0f
0,          5,          5,        1,     1024, 0x0144bd0f
`;

async function run(limits: NonNullable<NonNullable<Parameters<typeof createFfmpegCommand>[0]>["limits"]>, format = "framecrc", signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16",
      "-framerate", "4", "-itsoffset", "0.000000", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", format, "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, volume };
}

it("publishes the recorded 435-byte report at its exact output quota", async () => {
  assert.equal(Buffer.byteLength(report), 435);
  const result = await run({ maxOutputBytes: 435 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/out", "utf8"), report);
});

for (const limits of [{ maxOutputBytes: 434 }, { maxMemoryBytes: input.length + 2047 }]) {
  it(`does not publish when ${Object.keys(limits)[0]} is exhausted`, async () => {
    const result = await run(limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.volume.existsSync("/out"), false);
  });
}

it("keeps rawvideo output bounded by the actual packet bytes", async () => {
  const rejected = await run({ maxOutputBytes: input.length - 1 }, "rawvideo");
  assert.equal(rejected.exitCode, 1);
  assert.ok(rejected.stderr.includes("maxOutputBytes"), rejected.stderr);
  assert.equal(rejected.volume.existsSync("/out"), false);
  const accepted = await run({ maxOutputBytes: input.length }, "rawvideo");
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.deepEqual(accepted.volume.readFileSync("/out"), input);
});

it("retains CPU exhaustion and cancellation errors", async () => {
  await assert.rejects(run({ maxCpuMs: -1 }), { limitName: "maxCpuMs" });
  const reason = new Error("cancel checksum");
  await assert.rejects(run({ maxOutputBytes: 435 }, "framecrc", AbortSignal.abort(reason)), error => error === reason);
});

it("bounds packet scratch memory and releases it between frames and on failure", async () => {
  const doc = parseRawVideo(input, "16x16", "rgba", 4, new MediaBudgetTracker());
  for (const maxMemoryBytes of [2047, 2048]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes, maxOutputBytes: 435 });
    const pending = serializeFrameChecksum(doc, "framecrc", "adler32", undefined, undefined,
      budget, 2, undefined, undefined, true);
    if (maxMemoryBytes === 2047) await assert.rejects(pending, { limitName: "maxMemoryBytes" });
    else assert.equal(new TextDecoder().decode(await pending), report);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(budget.getStats().peakMemoryBytes, 2048);
  }
});
