import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/gif-packet-grouping.json" with { type: "json" };

// FFprobe 7.0.2 has no GIF stream tags, including files with comment extensions.
for (const [name, comment] of [
  ["plain", ""],
  ["comment", "21fe0653756d6d657200"],
  ["split comment", "21fe034f6e650354776f00"],
  ["two comments", "21fe034f6e650021fe0354776f00"]
] as const) {
  it(`omits undeclared GIF stream tags for ${name}`, async () => {
    const original = Buffer.from(fixtures.allzero, "hex");
    const bytes = Buffer.concat([original.subarray(0, 781), Buffer.from(comment, "hex"), original.subarray(781)]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.gif", bytes);
      for (const entries of ["stream_tags", "stream_tags=language", "stream=nb_frames,duration_ts:stream_tags"]) {
        const args = ["-v", "error", "-show_entries", entries, "-of", "json", "/clip.gif"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const expected = entries.startsWith("stream=")
          ? { programs: [], stream_groups: [], streams: [{ nb_frames: "4", duration_ts: 40 }] }
          : { streams: [{}] };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
