import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg emits positive integer zero while preserving floating volume signs", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.from("00000080ffffffff0000000001000000", "hex"));
    for (const [filter, expected] of [
      ["0:precision=fixed", [0, 0, 0, 0]],
      ["-4:precision=fixed", [0, 0, 0, 0]],
      ["0:precision=double", [-0, -0, 0, 0]]
    ] as const) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s32le", "-ar", "16000", "-ac", "1", "-i", "/in",
          "-af", `volume=${filter}`, "-f", "f64le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const bytes = Buffer.alloc(expected.length * 8);
      expected.forEach((sample, index) => bytes.writeDoubleLE(sample, index * 8));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), bytes, filter);
    }
  } finally { await fs.destroy(); }
});
