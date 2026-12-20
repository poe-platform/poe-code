import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const input = readFileSync(new URL("./fixtures/ffprobe-fragment-clocks.mp4", import.meta.url));

// Recorded FFprobe clocks: SIDX begins at 2048, while TFDT begins at zero.
for (const useTfdt of ["0", "1"]) {
  test(`bundled ffprobe selects fragmented MOV clocks with -use_tfdt ${useTfdt}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", "mov", "-use_tfdt", useTfdt,
          "-read_intervals", "%+#2", "-show_entries", "packet=pts,dts", "-of", "json", "/in.mp4"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const start = useTfdt === "0" ? 2048 : 0;
      assert.deepEqual(JSON.parse(stdout), { packets: [
        { pts: start, dts: start }, { pts: start + 1024, dts: start + 1024 }
      ] });
    } finally { await fs.destroy(); }
  });
}
