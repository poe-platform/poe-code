import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const input = encodeWav({ sampleRate: 48000, channels: [0, 1].map(channel =>
  Float64Array.from({ length: 4800 }, (_, i) => (channel && i >= 1920 && i < 3840 ? -1000 : 1000) / 32768)) });

async function run(args: string[], options: FfmpegCommandsOptions = {}, wav = input) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.wav", wav);
    const result = await createFfmpegCommand(options).execute({ command: "ffmpeg",
      args: ["-v", "error", "-y", "-i", "/in.wav", ...args, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    return { ...result, stderr: Buffer.concat(errors).toString(),
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : undefined };
  } finally { await fs.destroy(); }
}

for (const sample of [1000, 2000]) {
  test(`bundled aphasemeter preserves one second of PCM ${sample} while sinking video`, async () => {
    const wav = encodeWav({ sampleRate: 48000,
      channels: [new Float64Array(48000).fill(sample / 32768), new Float64Array(48000).fill(sample / 32768)] });
    const result = await run(["-filter_complex", "[0:a]aphasemeter=video=1[out][v];[v]nullsink",
      "-map", "[out]", "-f", "s16le"], {}, wav);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Buffer.alloc(192000);
    for (let i = 0; i < expected.length; i += 2) expected.writeInt16LE(sample, i);
    assert.deepEqual(result.output, expected);
  });
}

// Recorded FFmpeg 8.0.1 RGBA frame hashes for the 0.1-second stereo fixture above.
// Phase changes +1 -> -1 -> +1, exposing frame order, scroll history, and the short final frame.
for (const [options, rate, hashes] of [
  ["", 25, ["669624eec31d8f2c3aefb031b3b0262adfa1e2105b0bcf3cf25a72b5e199446b",
    "619e45a5d98b83238ccd9b550aa34ee1378896f29dc9b770179aca0499b6df3e",
    "dc7d00f4361d6e411152a077a02a09279d729d327fc3e5a4a1052c614b053060"]],
  [":r=7", 7, ["6b405386ba798bbd3ec7e51eabe9db98dafbc659fce768a6cb718b8671b5934e"]],
  [":mpc=red:rc=1:gc=2:bc=3", 25, ["23f5d34f8a36f52c86149ecc5ccd3865fcf0066df764b8e01a80a7c62722a5b7",
    "f6b70fe6acb5c193107fc586403c39fbed7f4a80b6f001a94bb536a9b18781ad",
    "817af37db4c9867c46ac99219389717da1a04a21d6a24ff762509c1a9a76db3e"]]
] as const) {
  test(`bundled phase video retains pixels, dimensions and timestamps: ${options || "defaults"}`, async () => {
    const args = ["-filter_complex", `[0:a]aphasemeter=s=8x12${options}[a][v];[a]anullsink`,
      "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "rgba"];
    const pixels = await run([...args, "-f", "rawvideo"]);
    assert.equal(pixels.exitCode, 0, pixels.stderr);
    assert.equal(pixels.output!.length, hashes.length * 384);
    assert.deepEqual(hashes.map((_, i) => createHash("sha256")
      .update(pixels.output!.subarray(i * 384, (i + 1) * 384)).digest("hex")), hashes);
    const checksum = await run([...args, "-f", "framecrc"]);
    assert.equal(checksum.exitCode, 0, checksum.stderr);
    const report = checksum.output!.toString();
    assert.ok(report.includes("#dimensions 0: 8x12\n"), report);
    assert.ok(report.includes(`#tb 0: 1/${rate}\n`), report);
    const frames = report.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").slice(0, 5).map(Number));
    assert.deepEqual(frames, hashes.map((_, i) => [0, i, i, 1, 384]));
  });
}

for (const reverse of [false, true]) {
  test(`both phase-meter pads preserve explicit map order (${reverse ? "video first" : "audio first"})`, async () => {
    const result = await run(["-filter_complex", "[0:a]asetpts=PTS+48000,aphasemeter=s=8x12[a][v]",
      "-map", reverse ? "[v]" : "[a]", "-map", reverse ? "[a]" : "[v]",
      "-copyts", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "framecrc"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const report = result.output!.toString();
    const video = reverse ? 0 : 1, audio = reverse ? 1 : 0;
    assert.ok(report.includes(`#media_type ${audio}: audio\n`), report);
    assert.ok(report.includes(`#media_type ${video}: video\n`), report);
    const frames = report.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").slice(0, 5).map(Number));
    assert.deepEqual(frames.filter(frame => frame[0] === video),
      [0, 1, 2].map(i => [video, 25 + i, 25 + i, 1, 384]));
    assert.deepEqual(frames.filter(frame => frame[0] === audio),
      [[audio, 48000, 48000, 1920, 7680], [audio, 49920, 49920, 1920, 7680], [audio, 51840, 51840, 960, 3840]]);
  });
}

test("video=0 remains a single-stream audio filter", async () => {
  const filtered = await run(["-af", "aphasemeter=video=0", "-f", "s16le"]);
  const original = await run(["-f", "s16le"]);
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.equal(original.exitCode, 0, original.stderr);
  assert.deepEqual(filtered.output, original.output);
  const invalid = await run(["-af", "aphasemeter", "-f", "s16le"]);
  assert.notEqual(invalid.exitCode, 0);
  assert.ok(invalid.stderr.includes("2 output(s)"), invalid.stderr);
});

test("phase video uses the default 800x400 dimensions", async () => {
  const result = await run(["-filter_complex", "aphasemeter[a][v];[a]anullsink", "-map", "[v]",
    "-frames:v", "1", "-f", "framecrc"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.output!.toString().includes("#dimensions 0: 800x400\n"));
});

for (const command of [createFfmpegCommand(), createFfprobeCommand()]) {
  test(`bundled ${command.name} lists aphasemeter as A->N`, async () => {
    const fs = createMemoryFuseFileSystem();
    const output: Uint8Array[] = [];
    try {
      const result = await command.execute({ command: command.name, args: ["-filters"], fs,
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write() {} }
      });
      assert.equal(result.exitCode, 0);
      const line = Buffer.concat(output).toString().split("\n").find(line => line.includes("aphasemeter"));
      assert.ok(line?.includes("A->N"), line);
    } finally { await fs.destroy(); }
  });
}

for (const stop of ["cancel", "memory", "execution"] as const) {
  test(`phase video respects ${stop} and releases reserved memory`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`stop phase video: ${stop}`);
    let reserved = 0, written = false;
    try {
      const result = createFfmpegCommand().execute({ command: "ffmpeg",
        args: ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
          "-filter_complex", "aphasemeter=s=8x12[a][v];[a]anullsink", "-map", "[v]",
          "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
        fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write() {
          assert.ok(reserved > 0);
          written = true;
          if (stop === "cancel") controller.abort(reason);
        } }, stderr: { async write() {} },
        checkBudget() { if (stop === "execution" && written) throw reason; },
        memoryBudget: { reserve(bytes) {
          if (stop === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      await assert.rejects(Promise.resolve(result), error => error === reason);
      assert.equal(written, stop !== "memory");
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("phase video cannot exceed its output file budget", async () => {
  const result = await run(["-filter_complex", "aphasemeter=s=8x12[a][v];[a]anullsink",
    "-map", "[v]", "-pix_fmt", "rgba", "-f", "rawvideo"], { limits: { maxFileBytes: 384 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("file write limit exceeded"), result.stderr);
});
