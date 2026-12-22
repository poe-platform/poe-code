import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";

for (const elapsed of [0, 1, 2]) {
  it(`checks the filters listing CPU budget before stdout at ${elapsed} ms`, async t => {
    const fs = createMemoryFuseFileSystem();
    const command = createFfmpegCommand({ limits: { maxCpuMs: 1 } });
    let stdout = "", stderr = "", calls = 0;
    // Keep construction and the entry check within budget; expire before publication.
    const clock = t.mock.method(Date, "now", () => 10000 + (calls++ < 2 ? 0 : elapsed));
    try {
      const result = await command.execute({
        command: "ffmpeg", ...createCommandArguments(["-hide_banner", "-filters"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("filter listing consumed stdin"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, elapsed > 1 ? 1 : 0, stderr);
      if (elapsed > 1) {
        assert.equal(stdout, "");
        assert.ok(stderr.includes("maxCpuMs"), stderr);
      } else {
        assert.ok(stdout.startsWith("Filters:\n"));
        assert.ok(stdout.includes("scale"));
        assert.ok(stdout.includes("volume"));
        assert.equal(stderr, "");
      }
    } finally {
      clock.mock.restore();
      await fs.destroy();
    }
  });
}
