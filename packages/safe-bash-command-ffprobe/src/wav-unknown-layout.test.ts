import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2-static: 4,224 PCM16 mono samples at 8 kHz, no speaker mask.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 256 * 33 }, (_, index) => index % 256))
]);
const expected = { programs: [], stream_groups: [], streams: [{ index: 0, channels: 1 }] };

for (const options of [[], ["-f", "wav"], ["-count_packets"]]) {
  it(`omits unknown PCM WAV speaker layout (${options.join(" ") || "automatic"})`, async () => {
    const args = ["-v", "error", "-of", "json", "-show_entries",
      "stream=index,channels,channel_layout", ...options, "/in"];
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => input)!)).toEqual(expected);
    } finally { await fs.destroy(); }
  });
}
