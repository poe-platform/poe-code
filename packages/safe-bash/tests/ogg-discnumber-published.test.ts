import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe stream tags after JSON decoding. Upstream WASM emits duplicate
// JSON keys for alias collisions, so the later field supplies the decoded value.
for (const codec of ["opus", "vorbis"]) for (const [name, disc] of [
  ["DISCNUMBER", "01"], ["DISCNUMBER-duplicate", "01;02"],
  ["DISCNUMBER-first", "02"], ["DISCNUMBER-last", "01"]
]) for (const input of ["/in.ogg", "-"]) {
  it(`bundled ffprobe converts ${codec} ${name} via ${input}`, async () => {
    const bytes = readFileSync(new URL(`../../safe-bash-command-ffprobe/src/fixtures/ogg-discnumber/${codec}-${name}.ogg`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      if (input !== "-") await writeFuseFile(fs, input, bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", "stream_tags", "-of", "json", input],
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {
          if (input === "-") for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
        })(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output).streams, [{ tags: { disc } }]);
    } finally { await fs.destroy(); }
  });
}
