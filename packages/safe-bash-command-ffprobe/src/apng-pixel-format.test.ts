import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 reports rgb24 in both stream and frame projections.
for (const { frames, inputHex } of fixtures) {
  it(`reports RGB24 for ${frames} APNG frames with automatic and explicit demuxing`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.png", bytes);
      for (const demuxer of [[], ["-f", "apng"]]) {
        const args = ["-v", "error", ...demuxer, "-count_packets", "-show_entries",
          "stream=pix_fmt:frame=pix_fmt", "-of", "json", "/clip.png"];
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
        const expected = { programs: [], stream_groups: [], streams: [{ pix_fmt: "rgb24" }],
          frames: Array.from({ length: frames }, () => ({ pix_fmt: "rgb24" })) };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
