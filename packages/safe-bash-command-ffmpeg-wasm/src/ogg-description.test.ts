import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFprobe 7.0.2 (@ffmpeg/core 0.12.10): group original comment names,
// then convert DESCRIPTION to comment; the later original-name group wins.
const cases = [
  ["DESCRIPTION", { comment: "01" }],
  ["DESCRIPTION-duplicate", { comment: "01;02" }],
  ["DESCRIPTION-first", { comment: "02" }],
  ["DESCRIPTION-last", { comment: "01" }],
  ["TITLE", { TITLE: "01" }]
] as const;

for (const codec of ["opus", "vorbis"]) for (const [name, tags] of cases) {
  const bytes = readFileSync(new URL(`./fixtures/ogg-description/${codec}-${name}.ogg`, import.meta.url));
  for (const target of ["/a.ogg", "-"]) {
    it(`ffprobe maps ${codec} ${name} via ${target}`, async () => {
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
        assert.deepEqual(JSON.parse(output), { streams: [{ tags }] });
        if (name !== "TITLE") assert.equal(output.split('"comment"').length, 2, "one comment entry only");
      } finally { await fs.destroy(); }
    });
  }
}
