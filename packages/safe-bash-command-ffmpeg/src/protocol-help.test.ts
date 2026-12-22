import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Recorded FFmpeg 7.0.2 output; the full protocol matrix belongs to FFprobe's shared formatter.
const subfile = "subfile AVOptions:\n  -start             <int64>      .D......... start offset (from 0 to I64_MAX) (default 0)\n  -end               <int64>      .D......... end offset (from 0 to I64_MAX) (default 0)\n\n";

for (const maxOutputBytes of [subfile.length, subfile.length - 1]) {
  it(`routes protocol help through the bounded command output (${maxOutputBytes} bytes)`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "";
    let stderr = "";
    const args = ["-hide_banner", "-h", "protocol=subfile"];
    try {
      const result = await createFfmpegCommand({ limits: { maxOutputBytes } }).execute({
        args, command: "ffmpeg", cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("protocol help consumed stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxOutputBytes === subfile.length) {
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: subfile, stderr: "" });
        assert.equal(evalSyncFfmpeg(args), subfile);
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, "");
        assert.ok(stderr.includes("maxOutputBytes"), stderr);
      }
    } finally {
      await fs.destroy();
    }
  });
}
