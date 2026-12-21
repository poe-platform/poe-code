import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [frames, reverse] of [[65, false], [257, false], [1025, false], [65, true]] as const) {
  test(`bundled ainterleave orders ${frames} stereo samples in whole frames (reverse=${reverse})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = [Buffer.alloc(frames * 16), Buffer.alloc(frames * 16)];
    const pcm = [Buffer.alloc(frames * 4), Buffer.alloc(frames * 4)];
    for (let i = 0; i < frames; i++) {
      const left = (i % 7 - 3) / 16;
      const right = (i % 11 - 5) / 32;
      const samples = [[left, right], [left / 2 + (i % 3 - 1) / 64, right / 2 + (i % 5 - 2) / 128]];
      for (const [input, channels] of samples.entries()) {
        for (const [channel, value] of channels.entries()) {
          inputs[input]!.writeDoubleLE(value, (i * 2 + channel) * 8);
          pcm[input]!.writeInt16LE(value * 32768, i * 4 + channel * 2);
        }
      }
    }
    // Independent PCM model: A[0:32], B[0:32], A[32:64], B[32:64], ...
    // Equal timestamps follow pad order, including both unpadded final frames.
    const expected: Buffer[] = [];
    for (let start = 0; start < frames; start += 32) {
      for (const input of reverse ? [1, 0] : [0, 1]) {
        expected.push(pcm[input]!.subarray(start * 4, Math.min(start + 32, frames) * 4));
      }
    }
    await writeFuseFile(fs, "/in", inputs[0]!);
    await writeFuseFile(fs, "/ref", inputs[1]!);
    let stderr = "";
    let reserved = 0;
    let reservations = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/ref", "-filter_complex",
        "[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];" +
        `${reverse ? "[b][a]" : "[a][b]"}ainterleave=nb_inputs=2:duration=longest[out]`,
        "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2 * frames * 4);
    assert.deepEqual(output, Buffer.concat(expected));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), inputs[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/ref")), inputs[1]);
    assert.ok(reservations > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxFileBytes: 16 }, { maxOperations: 1 }]) {
  test(`bundled ainterleave enforces ${Object.keys(limits)[0]} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.alloc(65 * 16));
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-filter_complex", "[0:a]asetnsamples=n=32:p=0,asplit[a][b];[a][b]ainterleave[out]",
        "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("limit exceeded"), stderr);
    assert.equal(reserved, 0);
  });
}
