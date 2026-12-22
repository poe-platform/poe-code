import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "../../safe-bash-command-ffmpeg/src/fixtures/output-time-base.json" with { type: "json" };

for (const { clock, output } of fixture.cases) {
  test(`bundled ffmpeg matches recorded output time base ${clock}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
        "-video_size", "16x16", "-framerate", "5", "-i", "/in", "-time_base", clock,
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "framecrc", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), output);
    assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
