import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const flag of ["-h", "-?", "-help", "--help"]) {
  it(`forwards missing codec help operands for ${flag} in both execution paths`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const target of [undefined, "encoder=missing_test", "decoder=absent_local"]) {
        const args = ["-hide_banner", flag, ...(target === undefined ? [] : [target])];
        // Recorded FFmpeg 7.0.2 diagnostics, with the existing portable bare help.
        const expected = target === undefined
          ? "Hyper fast Audio and Video encoder (safe-bash pure-AST engine)\nusage: ffmpeg [options] [[infile options] -i infile]... {[outfile options] outfile}...\n"
          : `Codec '${target.slice(target.indexOf("=") + 1)}' is not recognized by FFmpeg.\n`;
        assert.equal(evalSyncFfmpeg(args), expected);
        let stdout = "", stderr = "";
        const result = await createFfmpegCommand().execute({
          args, command: "ffmpeg", cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
      }
    } finally { await fs.destroy(); }
  });
}
