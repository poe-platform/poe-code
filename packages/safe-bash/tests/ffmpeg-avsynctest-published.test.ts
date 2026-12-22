import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import paletteCases from "./fixtures/ffmpeg-avsynctest-colors.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 YUV420P output; tests need no native executable.
for (const [rate, sampleRate, duration, sha256] of [
  [10, 8000, 0.2, "509349366748094e7ae2342deba6aef56c68add32c6a33f6a01e04ed8c2205c3"],
  [5, 16000, 0.4, "0a2ec70d639fed63dc08d82ad88ff1b7ff2c1f57cf720da024031c9ba41301bb"]
] as const) {
  test(`bundled avsynctest preserves ${rate} fps markers and ${sampleRate} Hz audio through source EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `avsynctest=s=320x180:fr=${rate}:sr=${sampleRate}:a=0.5:p=1:dl=1:d=${duration}[out0][out1]`,
        "-map", "0:v", "-f", "rawvideo", "/video", "-map", "0:a", "-f", "s16le", "/audio"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const video = await readFuseFile(fs, "/video");
    assert.equal(video.length, 2 * 320 * 180 * 3 / 2);
    assert.equal(createHash("sha256").update(video).digest("hex"), sha256);
    const audio = await readFuseFile(fs, "/audio");
    assert.equal(audio.length, sampleRate * duration * 2);
    assert.ok(audio.some(byte => byte !== 0), "the audio output contains the sync tone");
  });
}

for (const fixture of paletteCases) {
  test(`bundled avsynctest matches native palette ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const video = await readFuseFile(fs, "/out");
    assert.equal(video.length, fixture.bytes);
    assert.equal(createHash("sha256").update(video).digest("hex"), fixture.sha256);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("bundled avsynctest palette changes preserve both labels and synchronized audio", async t => {
  const audio: Uint8Array[] = [];
  const video: Uint8Array[] = [];
  for (const palette of ["fg=white:bg=black:ag=gray", "fg=red:bg=blue:ag=yellow"]) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `avsynctest=s=320x180:fr=10:sr=8000:a=0.5:p=1:d=0.2:${palette}[out0][out1]`,
        "-map", "0:1", "-f", "rawvideo", "/video", "-map", "0:0", "-f", "s16le", "/audio"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    video.push(await readFuseFile(fs, "/video"));
    audio.push(await readFuseFile(fs, "/audio"));
  }
  assert.equal(video[0]!.length, 172800);
  assert.equal(video[1]!.length, 172800);
  assert.notDeepEqual(video[0], video[1]);
  assert.equal(audio[0]!.length, 3200);
  assert.deepEqual(audio[0], audio[1]);
  assert.ok(audio[0]!.subarray(0, 1600).some(byte => byte !== 0), "the first frame contains the sync tone");
  assert.ok(audio[0]!.subarray(1600).every(byte => byte === 0), "the second frame is silent");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled avsynctest palette rendering stops on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(`stop avsynctest: ${stop}`);
    let writes = 0, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        "avsynctest=s=320x180:fr=10:sr=8000:fg=red:bg=blue:ag=yellow[out0][out1]",
        "-map", "0:v", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

test("bundled avsynctest refuses memory exhaustion before rendering", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("avsynctest memory refused");
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: paletteCases[1]!.args,
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory refusal"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
});
