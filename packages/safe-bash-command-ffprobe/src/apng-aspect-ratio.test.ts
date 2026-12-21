import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-aspect-ratio.json" with { type: "json" };

// Recorded FFprobe 7.0.2 ratios; the AST tests cover the full input matrix.
for (const fixture of fixtures.filter(({ name }) => ["4x3/3/phys", "16x12/12/units"].includes(name))) {
  for (const plain of [false, true]) {
    it(`projects APNG stream and every frame ratio for ${fixture.name}, plain=${plain}`, async () => {
      const source = Buffer.from(fixture.inputHex, "hex");
      const bytes = plain ? Buffer.concat([source.subarray(0, 33), source.subarray(54)]) : source;
      const frame = plain ? {} : { sample_aspect_ratio: fixture.sampleAspectRatio };
      const expected = {
        programs: [], stream_groups: [],
        streams: [plain ? {} : { ...frame, display_aspect_ratio: fixture.displayAspectRatio }],
        frames: Array.from({ length: fixture.frames }, () => frame)
      };
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/clip.png", bytes);
        for (const demuxer of [[], ["-f", "apng"]]) {
          const args = ["-v", "error", ...demuxer, "-count_packets", "-show_entries",
            "stream=sample_aspect_ratio,display_aspect_ratio:frame=sample_aspect_ratio", "-of", "json", "/clip.png"];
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
          expect(JSON.parse(stdout)).toEqual(expected);
          expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
        }
      } finally { await fs.destroy(); }
    });
  }
}
