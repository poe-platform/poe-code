import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Recorded FFmpeg 7.0.2 stdout, exit status 0 and empty stderr.
for (const [name, expected] of [
  ["absent_local", "Unknown protocol 'absent_local'.\n"],
  ["missing_test", "Unknown protocol 'missing_test'.\n"]
] as const) {
  it(`reports ${name} in sync and async help and enforces the output budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const flag of ["-h", "-?", "-help", "--help"]) {
        assert.equal(evalSyncFfmpeg(["-hide_banner", flag, `protocol=${name}`]), expected);
      }
      for (const fits of [true, false]) {
        let stdout = "", stderr = "";
        const result = await createFfmpegCommand({
          limits: { maxOutputBytes: expected.length - (fits ? 0 : 1) }
        }).execute({
          args: ["-hide_banner", "-h", `protocol=${name}`], command: "ffmpeg", cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, fits ? 0 : 1);
        assert.equal(stdout, fits ? expected : "");
        if (fits) assert.equal(stderr, "");
        else assert.ok(stderr.includes("maxOutputBytes"), stderr);
      }
    } finally { await fs.destroy(); }
  });
}
