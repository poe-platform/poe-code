import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "../../mp4-ast/src/fixtures/caf-info-key-width.json" with { type: "json" };

for (const { name, inputHex, expected } of cases) for (const explicit of [false, true]) {
  it(`bundled ffprobe limits CAF info keys: ${name}, forced=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.caf", Buffer.from(inputHex, "hex"));
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", ...(explicit ? ["-f", "caf"] : []), "-show_entries", "format_tags", "-of", "json", "/in.caf"],
        stdin: { [Symbol.asyncIterator]() { assert.fail("File input must not consume stdin"); } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output), expected);
    } finally { await fs.destroy(); }
  });
}
