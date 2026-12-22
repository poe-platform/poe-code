import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const statistics of [true, false]) {
  test(`bundled ffmpeg selects version 1 ${statistics ? "with" : "without"} a statistics file`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    // Recorded FFmpeg 7.0.2-static inputs and output: two 96-byte YUV420P frames.
    const input = Uint8Array.from({ length: 192 }, (_, index) => statistics ? index % 96 : index);
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-y", ...(!statistics ? ["-vstats_version", "1"] : []), "-f", "rawvideo",
        "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in",
        ...(statistics ? ["-vstats_version", "1", "-vstats_file", "/side"] : []), "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
    if (statistics) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/side")),
        "frame=     0 q= -0.0 f_size=     96 s_size=        0KiB time= 0.010 br=     1.5kbits/s avg_br=     0.0kbits/s type= ?\n" +
        "frame=     1 q= -0.0 f_size=     96 s_size=        0KiB time= 0.500 br=     1.5kbits/s avg_br=     1.5kbits/s type= ?\n");
    } else {
      const names = (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name));
      assert.ok(!names.some(name => name === "side" || name.startsWith("vstats_")), names.join(", "));
    }
  });
}
