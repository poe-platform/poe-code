import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2-static: 4,224 PCM16 mono samples at 8 kHz.
const bytes = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 8448 }, (_, index) => index % 256))
]);
const expected = { programs: [], stream_groups: [], streams: [
  { index: 0, codec_tag_string: "[1][0][0][0]", codec_tag: "0x0001" }
] };

for (const options of [[], ["-f", "wav"], ["-count_packets"]]) {
  it(`preserves PCM WAV codec tags with ${options.join(" ") || "automatic detection"}`, async () => {
    const args = ["-v", "error", "-of", "json", "-show_entries",
      "stream=index,codec_tag_string,codec_tag", ...options, "/in"];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}
