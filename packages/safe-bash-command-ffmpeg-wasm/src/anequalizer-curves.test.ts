import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg WASM 5.1.4 RGBA frame hashes. Native 7.0.2 aborts these
// mixed-output graphs in its scheduler and is not a successful video reference.
const cases = [
  ["linear", 64, 32, 6, "mgain=12:fscale=lin", "2932bc6db5d3ef5503b67103e9e92f9573139fb2fa421d0300638b43e6ccc3b3"],
  ["size", 96, 48, 6, "mgain=12:fscale=lin", "4878b24741d8d10fa3c18bbee4a24abcf1e2dce31174f5aee477bb1b332b4986"],
  ["gain scale", 64, 32, 6, "mgain=24:fscale=lin", "971c65121caef9d3bb1d155b8ade2213520db6e14e441485191d1a569dd46a87"],
  ["frequency scale", 64, 32, 6, "mgain=12:fscale=log", "1fbb9c219ac129bf86e9c288611bb61a524b9c4cf48ca58d630d935dbcb977f8"],
  ["colors", 64, 32, 6, "mgain=12:fscale=lin:colors=blue|yellow", "98a476abccf0d4890c1b8e6144e949ac83f003a15e83627db9db48d4f94c1059"],
  ["unity", 64, 32, 0, "mgain=12:fscale=lin", "e829c2912cd8cb311acf36b8bab6cd5f65bfc8bdfb21be4251b4e32b755883b5"]
] as const;

function inputPcm(samples: number): Buffer {
  const input = Buffer.alloc(samples * 16);
  for (let i = 0; i < samples; i++) {
    input.writeDoubleLE(Math.sin(2 * Math.PI * 1000 * i / 8000) / 16, i * 16);
    input.writeDoubleLE((i % 7 - 3) / 32, i * 16 + 8);
  }
  return input;
}

for (const [name, width, height, gain, display, hash] of cases) {
  for (const samples of [128, 512, 1024]) {
    test(`anequalizer response ${name} renders ${samples} stereo samples`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inputPcm(samples);
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      let checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-filter_complex", `[0:a]anequalizer=params='c0 f=1000 w=200 g=${gain} t=0':curves=1:size=${width}x${height}:${display}[a][v];[a]anullsink`,
          "-map", "[v]", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      const frameBytes = width * height * 4;
      // FFmpeg 8 demuxes this PCM into 512-sample packets; 5.1 used 256.
      assert.equal(output.length, frameBytes * Math.ceil(samples / 512));
      for (let offset = 0; offset < output.length; offset += frameBytes) {
        const frame = output.subarray(offset, offset + frameBytes);
        assert.equal(createHash("sha256").update(frame).digest("hex"), hash);
        if (name === "colors") {
          const recolored = frame.slice();
          for (let i = 0; i < recolored.length; i += 4) {
            if (recolored[i + 2] === 255) recolored.set([255, 0, 0, 255], i);
            else if (recolored[i] === 255) recolored.set([0, 128, 0, 255], i);
          }
          assert.equal(createHash("sha256").update(recolored).digest("hex"), cases[0][5]);
        }
        if (gain === 0) {
          const expected = new Uint8Array(frameBytes);
          for (let x = 0; x < width; x++) expected.set([0, 128, 0, 255], (height / 2 * width + x) * 4);
          assert.deepEqual(frame, expected);
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}

test("anequalizer keeps equalized audio and response video usable together", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inputPcm(1024));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]asetnsamples=n=256:p=0,anequalizer=params='c0 f=1000 w=200 g=6 t=0':curves=1:size=64x32:mgain=12:fscale=lin[a][v];[v]showinfo[out]",
      "-map", "[out]", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "rgba", "-f", "rawvideo", "/video",
      "-map", "[a]", "-c:a", "pcm_s16le", "-f", "s16le", "/audio"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  for (const time of ["0.032", "0.064", "0.096", "0.128"]) {
    assert.ok(stderr.includes(`pts_time:${time} `), stderr);
  }
  const video = await readFuseFile(fs, "/video");
  assert.equal(video.length, 64 * 32 * 4 * 4);
  assert.equal(createHash("sha256").update(video).digest("hex"), "57c423c2cca4885b9739e99dc567c0dcac450f2c6041537603335490d64dba11");
  const audio = await readFuseFile(fs, "/audio");
  assert.equal(audio.length, 1024 * 4);
  // Independently recorded audio agrees in native 7.0.2 and WASM 5.1.4.
  assert.equal(createHash("sha256").update(audio).digest("hex"), "447fdb6b89dfdb8813daa09898b86f0e45e4d5b0abded65f010229dd94030d77");
});

for (const limits of [{ maxFileBytes: 100 }, { maxOperations: 1 }]) {
  test(`anequalizer response preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inputPcm(128));
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-filter_complex", "[0:a]anequalizer=params='c0 f=1000 w=200 g=6 t=0':curves=1:size=64x32[a][v];[a]anullsink",
        "-map", "[v]", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);
  });
}
