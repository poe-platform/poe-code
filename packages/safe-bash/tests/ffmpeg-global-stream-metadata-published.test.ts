import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded @ffmpeg/core 0.12.10: stream TITLE precedes the generated encoder;
// default global metadata excludes stream tags. Inputs contain no other tags.
for (const codec of ["opus", "vorbis"]) for (const tag of ["TITLE", "none"]) {
  const bytes = readFileSync(new URL(`./fixtures/ogg-global-metadata/${codec}-${tag}.ogg`, import.meta.url));
  for (const target of ["/a.ogg", "-"]) for (const forced of [false, true]) {
    it(`bundled ffmpeg exports ${codec} ${tag} stream metadata: ${target}, forced=${forced}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (target !== "-") await writeFuseFile(fs, target, bytes);
        for (const source of [undefined, "0:s:0", "0:s", "0:s:a:0"]) {
          let output = "", diagnostic = "";
          const result = await createFfmpegCommand({ limits: { maxInputBytes: bytes.length } }).execute({
            command: "ffmpeg",
            args: ["-v", "error", ...(forced ? ["-f", "ogg"] : []), "-i", target,
              ...(source === undefined ? [] : ["-map_metadata", source]), "-f", "ffmetadata", "-"],
            cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {
              if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13)
                yield bytes.subarray(offset, offset + 13);
            })(),
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, `${source}: ${diagnostic}`);
          assert.equal(diagnostic, "");
          const lines = output.trimEnd().split("\n");
          const encoder = lines.pop();
          assert.ok(encoder?.startsWith("encoder=Lavf"), output);
          assert.deepEqual(lines, [";FFMETADATA1", ...(source !== undefined && tag === "TITLE" ? ["TITLE=01"] : [])], source);
        }
      } finally { await fs.destroy(); }
    });
  }
}
