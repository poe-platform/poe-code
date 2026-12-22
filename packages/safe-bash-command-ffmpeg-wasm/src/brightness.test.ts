import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import recordings from "./fixtures/brightness.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 / frei0r 1.8.0: the complete 32×32 frame repeats this 256-byte block.
for (const recording of recordings) {
  test(`frei0r brightness ${recording.parameter} matches the complete recorded RGBA frame`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "32x32",
        "-framerate", "4", "-i", "/in", "-vf", `frei0r=filter_name=brightness:filter_params=${recording.parameter}`,
        "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(recording.rgba.repeat(16), "hex"));
    for (let i = 3; i < input.length; i += 4) assert.equal(output[i], input[i], `alpha at ${i}`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

for (const [parameter, rgb] of [
  ["", [1, 127, 255]],
  [":0", [0, 0, 0]],
  [":0.25", [0, 63, 127]],
  [":0.501", [1, 127, 255]],
  [":0.75", [128, 191, 255]],
  [":1", [255, 255, 255]]
] as const) {
  test(`brightness${parameter} handles positional parameters and retains each frame's alpha`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from([1, 127, 255, 0, 1, 127, 255, 173]);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "1x1",
        "-framerate", "4", "-i", "/in", "-vf", `frei0r=brightness${parameter}`,
        "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from([...rgb, 0, ...rgb, 173]));
  });
}

for (const parameter of ["-0.1", "1.1", "NaN", "inf", "1e999", "no", "0.5junk", "0.5|0.75"]) {
  test(`rejects brightness parameter ${parameter} before replacing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=4x4",
        "-vf", `frei0r=brightness:${parameter}`, "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("brightness"), stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
  });
}
