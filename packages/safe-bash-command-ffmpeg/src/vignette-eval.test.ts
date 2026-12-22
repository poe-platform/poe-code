import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixtures from "./fixtures/vignette-eval.json" with { type: "json" };

// Ten-frame, byte-exact recordings from FFmpeg 7.0.2.
for (const fixture of fixtures.cases) {
  it(`matches vignette ${fixture.name} angle evaluation`, async () => {
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
    for (const [path, hex] of Object.entries(fixture.files)) files.set(path, Buffer.from(hex as string, "hex"));
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(files.get("/out")!), Buffer.from(fixture.expectedHex, "hex"));
  });
}
