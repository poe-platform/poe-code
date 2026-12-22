import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 output for 4,224 PCM samples at 8 kHz, mono s16le.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 256 * 33 }, (_, index) => index % 256))
]);
const disposition = {
  default: 0, dub: 0, original: 0, comment: 0, lyrics: 0, karaoke: 0,
  forced: 0, hearing_impaired: 0, visual_impaired: 0, clean_effects: 0,
  attached_pic: 0, timed_thumbnails: 0, non_diegetic: 0, captions: 0,
  descriptions: 0, metadata: 0, dependent: 0, still_image: 0
};

it.each([
  { writer: "json", options: ["-show_streams"], expected: disposition },
  { writer: "json", options: ["-show_entries", "stream=index:stream_disposition=default"], expected: { default: 0 } },
  { writer: "default", options: ["-show_streams"], expected: "DISPOSITION:default=0\nDISPOSITION:dub=0\n" },
  { writer: "compact", options: ["-show_streams"], expected: "|disposition:default=0|disposition:dub=0|" },
  { writer: "csv", options: ["-show_streams"], expected: "," + Array(18).fill("0").join(",") },
  { writer: "flat", options: ["-show_streams"], expected: "streams.stream.0.disposition.default=0\nstreams.stream.0.disposition.dub=0\n" },
  { writer: "ini", options: ["-show_streams"], expected: "[streams.stream.0.disposition]\ndefault=0\ndub=0\n" }
])("reports WAV dispositions with $writer $options", async ({ writer, options, expected }) => {
  const args = ["-v", "error", "-of", writer, ...options, "/in"];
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
    const sync = evalSyncFfprobe(undefined, args, () => input)!;
    expect(stdout).toBe(sync);
    for (const output of [stdout, sync]) {
      if (typeof expected === "string") { expect(output).toContain(expected); continue; }
      const { streams } = JSON.parse(output);
      expect(streams).toHaveLength(1);
      expect(streams[0].disposition).toMatchObject(expected);
      if (options[0] === "-show_entries") expect(streams[0]).toEqual({ index: 0, disposition: expected });
    }
  } finally { await fs.destroy(); }
});
