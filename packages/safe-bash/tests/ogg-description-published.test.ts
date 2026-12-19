import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const [fixture, target, comment] of [
  ["opus-DESCRIPTION-first.ogg", "/a.ogg", "02"],
  ["vorbis-DESCRIPTION-last.ogg", "-", "01"]
] as const) {
  it(`bundled ffprobe emits one winning Ogg comment for ${fixture}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/ogg-description/${fixture}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      if (target !== "-") await writeFuseFile(fs, target, bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", "stream_tags", "-of", "json", target],
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {
          if (target === "-") for (let at = 0; at < bytes.length; at += 13)
            yield bytes.subarray(at, at + 13);
        })(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output), { streams: [{ tags: { comment } }] });
      assert.equal(output.split('"comment"').length, 2, "one comment entry only");
    } finally { await fs.destroy(); }
  });
}
