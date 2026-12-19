import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg starts afftdn noise sampling with both option and value aliases", async () => {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  // Recorded FFmpeg 7.0.2/@ffmpeg/core 0.12.10: starting sampling keeps
  // the control PCM unchanged; the captured profile is not applied yet.
  let control: Uint8Array | undefined;
  for (const option of ["", ":sample_noise=start", ":sn=start", ":sample_noise=begin", ":sn=begin"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `afftdn=nf=-35${option}`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, `${option}: ${stderr}`);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      if (control) assert.deepEqual(output, control, option);
      else control = output;
    } finally {
      await fs.destroy();
    }
  }
});
