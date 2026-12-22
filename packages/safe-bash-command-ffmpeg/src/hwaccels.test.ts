import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const report = "Hardware acceleration methods:\n\n";

it("lists no portable hardware accelerators synchronously without reading input", () => {
  assert.equal(evalSyncFfmpeg(["-hide_banner", "-hwaccels"], undefined,
    () => { throw new Error("read input"); }), report);
});

for (const maxOutputBytes of [report.length, report.length - 1]) {
  it(`lists hardware acceleration without input within a ${maxOutputBytes}-byte output budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    const open = mock.method(fs, "open", () => { throw new Error("open input"); });
    let stdout = "", stderr = "";
    try {
      const result = await createFfmpegCommand({ limits: { maxOutputBytes, maxInputBytes: 1 } }).execute({
        command: "ffmpeg", args: ["-hide_banner", "-hwaccels"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("read stdin"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(open.mock.callCount(), 0);
      if (maxOutputBytes === report.length) {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stdout, report);
        assert.equal(stderr, "");
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, "");
        assert.ok(stderr.includes("maxOutputBytes"), stderr);
      }
    } finally { open.mock.restore(); await fs.destroy(); }
  });
}
