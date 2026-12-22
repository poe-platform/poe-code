import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

it("preserves demuxer help operands and output limits in both execution paths", async () => {
  const fs = createMemoryFuseFileSystem();
  const expected = "Demuxer wav [WAV / WAVE (Waveform Audio)]:\nWAV demuxer AVOptions:\n  -ignore_length     <boolean>    .D......... Ignore length (default false)\n  -max_size          <int>        .D......... max size of single packet (from 0 to 2147483647) (default 0)\n\n";
  try {
    for (const flag of ["-h", "-?", "-help", "--help"]) {
      const args = ["-hide_banner", flag, "demuxer=wav"];
      assert.equal(evalSyncFfmpeg(args), expected);
      for (const maxOutputBytes of [Buffer.byteLength(expected), Buffer.byteLength(expected) - 1]) {
        let stdout = "", stderr = "";
        const result = await createFfmpegCommand({ limits: { maxOutputBytes } }).execute({
          args, command: "ffmpeg", cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        if (maxOutputBytes === Buffer.byteLength(expected)) {
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stdout, expected);
          assert.equal(stderr, "");
        } else {
          assert.equal(result.exitCode, 1);
          assert.equal(stdout, "");
          assert.ok(stderr.includes("maxOutputBytes"), stderr);
        }
      }
    }
    assert.equal(evalSyncFfmpeg(["-h", "demuxer=ogg"]), "Demuxer ogg [Ogg]:\n");
  } finally { await fs.destroy(); }
});
