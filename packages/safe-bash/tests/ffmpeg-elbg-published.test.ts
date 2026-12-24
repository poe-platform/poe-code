import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import seeds from "./fixtures/ffmpeg-elbg-seed.json" with { type: "json" };

// Exact FFmpeg 7.0.2 recordings with four codewords and one refinement step.
// These inputs distinguish seed 7 from 42 at both sizes.
for (const { size, inputHex, outputs } of seeds) {
  test(`bundled ELBG preserves seeded quantization and aliases at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    assert.notEqual(outputs[0]!.framecrc, outputs[1]!.framecrc);
    for (const { seed, framecrc } of outputs) {
      for (const option of ["s", "seed"]) {
        for (let repeat = 0; repeat < 3; repeat++) {
          let stderr = "", reserved = 0, peak = 0, checks = 0;
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo",
              "-pixel_format", "rgba", "-video_size", size, "-framerate", "3", "-i", "/in",
              "-vf", `elbg=codebook_length=4:nb_steps=1:pal8=0:use_alpha=0:${option}=${seed}`,
              "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "framecrc", "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: toByteSource(""), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            checkBudget() { checks++; },
            memoryBudget: { reserve(bytes) {
              reserved += bytes;
              peak = Math.max(peak, reserved);
              return () => { reserved -= bytes; };
            } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), framecrc,
            `${option}=${seed}, repeat ${repeat}`);
          assert.ok(checks > 1);
          assert.ok(peak > input.length);
          assert.equal(reserved, 0);
        }
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled ELBG admits scratch and output memory before allocating its worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("ELBG memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-f", "lavfi", "-i", "testsrc=size=8x8",
      "-vf", "elbg=l=4:n=1:s=7", "-frames:v", "1", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled ELBG stops ongoing quantization on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`ELBG ${stop}`);
    let reserved = 0, bytes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=32x32:rate=3",
        "-vf", "elbg=l=4:n=1:s=7", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: toByteSource(""), stderr: { async write() {} },
      stdout: { async write(chunk) {
        assert.ok(reserved > 0);
        bytes += chunk.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && bytes > 0) throw reason; },
      memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
    }), error => error === reason);
    assert.ok(bytes > 0, "quantization must produce output before interruption");
    assert.equal(reserved, 0);
  });
}

test("bundled FFmpeg ELBG replaces RGB checkerboards with their one-codeword centroid", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const width = 8, height = 6, frames = 4;
  const input = Buffer.alloc(width * height * frames * 3);
  for (let frame = 0; frame < frames; frame++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = ((frame * height + y) * width + x) * 3;
        input.set((x + y + frame) % 2 ? [254, 192, 128] : [0, 64, 128], offset);
      }
    }
  }
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
      "-vf", "elbg=codebook_length=1:nb_steps=2:seed=42", "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  // FFmpeg 7.0.2 recording and exact channel means agree on RGB (127, 128, 128).
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
    Buffer.alloc(input.length).fill(Buffer.from([127, 128, 128])));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
