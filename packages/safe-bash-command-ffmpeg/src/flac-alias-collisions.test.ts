import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Recorded FFmpeg WASM 0.12.10 output; repeated original names still join with semicolons.
for (const [name, expected] of [["TRACKNUMBER-first", "track=02"], ["TRACKNUMBER-last", "track=01"], ["TRACKNUMBER-duplicate", "track=01\\;02"]]) {
  for (const target of ["/in.flac", "-"]) for (const explicit of [false, true]) {
    it(`exports ${name} to FFmetadata via ${target}, forced=${explicit}`, async () => {
      const bytes = readFileSync(new URL(`./fixtures/flac-alias-collisions/${name}.flac`, import.meta.url));
      const volume = Volume.fromJSON(target === "-" ? {} : { [target]: bytes });
      const args = ["-v", "error", ...explicit ? ["-f", "flac"] : [], "-i", target, "-f", "ffmetadata", "-"];
      let output = "", diagnostic = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { if (target === "-") for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13); })(),
        stdout: { async write(chunk: Uint8Array) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk: Uint8Array) { diagnostic += new TextDecoder().decode(chunk); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, diagnostic);
      let syncOutput = "";
      assert.equal(evalSyncFfmpeg(target === "-" ? bytes : undefined, ["-y", ...args.slice(0, -1), "/out.meta"],
        () => bytes, (_path, value) => { syncOutput = new TextDecoder().decode(value); return true; }), "");
      for (const text of [output, syncOutput]) assert.deepEqual(text.trim().split("\n"), [";FFMETADATA1", expected, "encoder=Lavf61.7.100"]);
    });
  }
}
