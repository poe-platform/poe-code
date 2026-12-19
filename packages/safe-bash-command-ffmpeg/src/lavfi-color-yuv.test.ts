import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 WASM rawvideo SHA256 results; no reference process in tests.
for (const [source, sha256] of [
  ["color=c=red:s=16x16:r=4:d=0.5", "312eabd672f95379cb4f35fe10e47f0893084cf1bc80346e445ae73574c6abb3"],
  ["color=c=red:s=16x16:r=10:d=0.5", "bc6ae3fc2bca0060b19fa548b27e95a26ec9ecd4b6a54ca45d345a1b27f3df6c"],
  ["color=c=0x224466:s=16x16:r=4:d=0.5", "5e26c41d4201b1d48c6ba06c89df1cd1a3290988d620f5e70bc270bb87a86ad3"],
  ["color=c=0x224466:s=16x16:r=10:d=0.5", "fea6a797f4f09d7a36e5fe909ce27391a2a5f3984dda22e954512d586b816256"],
  ["color=c=red:s=32x24:r=4:d=0.5", "bffb2827dacaf69693036ec37a1cd7a8e49407d7ad292cb091f783c5ba01c4f3"],
  ["color=c=red:s=32x24:r=10:d=0.5", "32eba54c71153ac9c7adcf574ade1bd7cd77f04860fd9e99585e3a7b3f24f403"],
  ["color=c=0x224466:s=32x24:r=4:d=0.5", "217bf19a0ce94bdd0e22d4722ceb9cc6d1c8935b0faa13292304bac76726f37a"],
  ["color=c=0x224466:s=32x24:r=10:d=0.5", "ce93f7bd4cd2dbfcc05f72d21b6da0bb2149ff39b6722ae65dd008eb7deb8631"],
  ["color=c=red:s=64x48:r=4:d=0.5", "a13ea6adc77b2372f1de0a5568fcc0164a28a00331870d95d1fa898802c0f6e4"],
  ["color=c=red:s=64x48:r=10:d=0.5", "2fae44e6ceba307ad8c2cd50900cb7635875b61941e5a7ab9394f982f82d0fc5"],
  ["color=c=0x224466:s=64x48:r=4:d=0.5", "21b4b13e8cdae1ac6f378aa00a8f4f010b8e1cf4bd3853891ba60b668691783b"],
  ["color=c=0x224466:s=64x48:r=10:d=0.5", "f6ea35acdcb1c7da71df167871ae23a22b98539b0bf4d9ae495d6c99da0a6181"],
] as const) {
  it(`retains native YUV420P planes for ${source}`, async () => {
    const { result, stderr, volume } = await render(source);
    assert.equal(result.exitCode, 0, stderr);
    const options = Object.fromEntries(source.slice(6).split(":").map(option => option.split("=")));
    const [width, height] = options.s!.split("x").map(Number);
    const lumaSize = width! * height!;
    const frameSize = lumaSize * 1.5;
    const frames = Number(options.r) / 2;
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, frameSize * frames);
    const values = options.c === "red" ? [81, 90, 240] : [69, 148, 111];
    const frame = Buffer.concat(values.map((value, plane) => Buffer.alloc(lumaSize / (plane ? 4 : 1), value)));
    for (let i = 0; i < frames; i++) assert.deepEqual(output.subarray(i * frameSize, (i + 1) * frameSize), frame);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
  });
}

for (const source of [
  "color=size=32x24:rate=5:duration=0.4:sar=3/2:color=red",
  "color=c=red:s=96x64:r=15/2:d=0.4",
  "color=color=red:size=96x64:rate=15/2:duration=0.4"
]) {
  it(`preserves native planes and finite frame count for ${source}`, async () => {
    const { result, stderr, volume } = await render(source, ["-frames:v", "4"]);
    assert.equal(result.exitCode, 0, stderr);
    const lumaSize = source.includes("32x24") ? 32 * 24 : 96 * 64;
    const frames = source.includes("32x24") ? 2 : 3;
    const frame = Buffer.concat([Buffer.alloc(lumaSize, 81), Buffer.alloc(lumaSize / 4, 90), Buffer.alloc(lumaSize / 4, 240)]);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.concat(Array.from({ length: frames }, () => frame)));
  });
}

for (const limits of [{ maxMemoryBytes: 1407 }, { maxMemoryBytes: 2815 }, { maxFrames: 1 }, { maxPixelsPerFrame: 255 }, { maxOutputBytes: 767 }]) {
  it(`rejects color output within ${JSON.stringify(limits)} without overwriting the destination`, async () => {
    const { result, stderr, volume } = await render("color=red:s=16x16:r=4:d=0.5", [], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("checks the caller budget within color frame generation", async () => {
  const checks: number[] = [];
  for (const size of [16, 128]) {
    let count = 0;
    const { result, stderr } = await render(`color=red:s=${size}x${size}:r=1:d=1`, [], undefined, () => { count++; });
    assert.equal(result.exitCode, 0, stderr);
    checks.push(count);
  }
  assert.ok(checks[1]! > checks[0]!, "larger frames must checkpoint during pixel work");
  let count = 0;
  const reason = new Error("color work exhausted");
  await assert.rejects(render("color=red:s=128x128:r=1:d=1", [], undefined, () => {
    if (++count > checks[0]!) throw reason;
  }), error => error === reason);
});

async function render(source: string, args: string[] = [], options?: FfmpegCommandsOptions, checkBudget?: () => void) {
  const volume = Volume.fromJSON({ "/out": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    ...(checkBudget ? { checkBudget } : {}),
    args: ["-v", "error", "-y", "-f", "lavfi", "-i", source, ...args, "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}
