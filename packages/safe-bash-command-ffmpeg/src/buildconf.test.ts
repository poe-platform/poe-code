import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const report = "\n  configuration:\n    pure-AST; no native FFmpeg libraries\n";

it("reports the portable build configuration synchronously without input", () => {
  assert.equal(evalSyncFfmpeg(["-hide_banner", "-buildconf"], undefined, () => { throw new Error("read input"); }), report);
});

for (const maxOutputBytes of [report.length, report.length - 1]) {
  it(`prints build configuration without input within a ${maxOutputBytes}-byte output budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createFfmpegCommand({ limits: { maxOutputBytes, maxInputBytes: 1 } }).execute({
        command: "ffmpeg", args: ["-hide_banner", "-buildconf"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("read stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxOutputBytes === report.length) {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stdout, report);
        assert.equal(stderr, "");
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, "");
        assert.ok(stderr.includes("maxOutputBytes"), stderr);
      }
    } finally { await fs.destroy(); }
  });
}
