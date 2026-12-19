import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-fieldmatch-combdbg.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 WASM results for eight nonconstant 32x24 YUV444P
// frames. Default combmatch=sc avoids the newer full-comb fallback.
async function run(input: Buffer, option: string, level = "debug") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", level, "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "32x24", "-framerate", "24", "-i", "/in", "-vf",
        `fieldmatch${option ? `=combdbg=${option}` : ""},showinfo`, "-vsync", "0",
        "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    const lines = stderr.split("\n").map(line => line.slice(line.indexOf("] ") + 2));
    return { output, combs: lines.filter(line => line.includes("COMBS:")),
      frames: lines.filter(line => line.includes("pts_time:") && line.includes("iskey:")) };
  } finally {
    await fs.destroy();
  }
}

for (const fixture of fixtures) {
  test(`bundled fieldmatch computes comb debug scores without changing ${fixture.name} pixels`, async () => {
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    const baseline = await run(input, "");
    assert.equal(createHash("sha256").update(baseline.output).digest("hex"), fixture.sha256);
    assert.deepEqual(baseline.combs, fixture.logs);
    assert.equal(baseline.frames.length, 8);
    const pcnub = await run(input, "pcnub");
    assert.deepEqual(pcnub.output, baseline.output);
    assert.deepEqual(pcnub.frames, baseline.frames);
    assert.equal(pcnub.combs.length, 16);
    if (fixture.debugLogs) assert.deepEqual(pcnub.combs, fixture.debugLogs);
    const pcn = await run(input, "pcn");
    assert.deepEqual(pcn.output, baseline.output);
    assert.deepEqual(pcn.frames, baseline.frames);
    assert.equal(pcn.combs.length, 16);
    for (let index = 0; index < 16; index += 2) {
      // p/c/n scores agree in both modes; pcn leaves b/u uncomputed.
      assert.equal(pcn.combs[index], `${pcnub.combs[index]!.slice(0, 18)}  -1  -1`);
    }
  });
}

test("bundled fieldmatch accepts numeric debug modes and respects log levels", async () => {
  const input = inflateSync(Buffer.from(fixtures[0]!.inputDeflate, "base64"));
  const info = await run(input, "2", "info");
  assert.deepEqual(info.combs, fixtures[0]!.debugLogs!.filter(line => line.startsWith("COMBS:")));
  const quiet = await run(input, "1", "error");
  assert.deepEqual(quiet.output, info.output);
  assert.deepEqual(quiet.combs, []);
  assert.deepEqual(quiet.frames, []);
});
