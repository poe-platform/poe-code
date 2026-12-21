import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const rate of [1, 4, 8]) {
  it(`bundled ffmpeg emits one lavfi color frame at ${rate} fps`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "lavfi", "-i", `color=size=64x48:rate=${rate}:duration=1`,
          "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.alloc(9216));
    } finally {
      await fs.destroy();
    }
  });
}
