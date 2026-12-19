import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg WASM 5.1.4: RGB testsrc selects yuv444p, preserving
// 60x45 through default scaling, explicit 4:4:4 encoding and PNG extraction.
test("bundled FFmpeg preserves odd visible height through MP4 scaling and PNG extraction", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  async function run(args: string[], probe = false) {
    let stdout = "", stderr = "";
    const command = probe ? createFfprobeCommand() : createFfmpegCommand();
    const result = await command.execute({
      command: command.name, args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  }
  const generated = await run(["-v", "error", "-f", "lavfi", "-i", "testsrc=size=120x90:rate=15:duration=1", "/raw.mp4"]);
  assert.equal(generated.exitCode, 0, generated.stderr);

  for (const [path, height, options] of [
    ["resized", 45, []], ["full", 45, ["-pix_fmt", "yuv444p"]], ["even", 44, []]
  ] as const) {
    const scaled = await run(["-v", "error", "-i", "/raw.mp4", "-vf", `scale=60:${height}`, ...options, `/${path}.mp4`]);
    assert.equal(scaled.exitCode, 0, scaled.stderr);
    const extracted = await run(["-v", "error", "-i", `/${path}.mp4`, "-frames:v", "1", `/${path}.png`]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    for (const [extension, pixFmt] of [["mp4", "yuv444p"], ["png", "rgb24"]]) {
      const probe = await run(["-v", "error", "-show_entries", "stream=width,height,pix_fmt", "-of", "json", `/${path}.${extension}`], true);
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.deepEqual(JSON.parse(probe.stdout).streams, [{ width: 60, height, pix_fmt: pixFmt }]);
    }
    // Inspect the actual PNG header too; metadata-only correction is insufficient.
    const png = Buffer.from(await readFuseFile(fs, `/${path}.png`));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), 60);
    assert.equal(png.readUInt32BE(20), height);
  }
});
