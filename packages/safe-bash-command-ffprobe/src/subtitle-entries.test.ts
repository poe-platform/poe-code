import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const bytes = readFileSync(new URL("./fixtures/mp4-ast/attachments.mkv", import.meta.url));
const subtitle = { media_type: "subtitle", pts: 100000 };
// Recorded @ffmpeg/core 0.12.10 projections of the unchanged Matroska fixture.
const intervals = [
  { interval: undefined, frames: [{}, {}, subtitle, ...Array.from({ length: 14 }, () => ({}))] },
  { interval: "%+#3", frames: [{}, {}, subtitle] },
  { interval: "0.25%+#3", frames: [subtitle, {}, {}] },
  { interval: "0%+#1,0%+#1", frames: [{}, {}] }
];

for (const selected of [false, true]) {
  for (const { interval, frames } of intervals) {
    it(`projects subtitle entries with selection=${selected}, interval=${interval}`, async () => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/tracks.mkv", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: 33089, maxOutputBytes: 8192, maxMemoryBytes: 2097152, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-count_frames", "-show_entries", "subtitle=pts,media_type", "-of", "json",
          ...(selected ? ["-select_streams", "s"] : []),
          ...(interval ? ["-read_intervals", interval] : []), "/tracks.mkv"
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      const expected = selected
        ? interval === "0%+#1,0%+#1" ? [subtitle, subtitle] : [subtitle]
        : frames;
      const probe = JSON.parse(output);
      expect(Object.keys(probe)).toEqual(["frames"]);
      expect(probe.frames).toHaveLength(expected.length);
      // Check every projected row, including empty audio rows, independently of demux ordering.
      expect(probe.frames.filter((frame: object) => Object.keys(frame).length)).toEqual(
        expected.filter(frame => Object.keys(frame).length));
    });
  }
}

it("keeps an empty subtitle projection inactive", () => {
  expect(JSON.parse(evalSyncFfprobe(undefined, ["-v", "error", "-of", "json",
    "-show_entries", "subtitle=", "/tracks.mkv"], () => bytes)!)).toEqual({});
});

for (const entries of ["subtitle=pts,media_type", "frame=:subtitle=pts,media_type"]) {
  it(`activates synchronous subtitle reporting for ${entries} without a frame counter`, () => {
    const output = evalSyncFfprobe(undefined, ["-v", "error", "-of", "json", "-select_streams", "s",
      "-show_entries", `${entries}:stream=index,nb_read_frames`, "/tracks.mkv"], () => bytes);
    expect(JSON.parse(output!)).toEqual({ frames: [subtitle], programs: [], stream_groups: [],
      streams: [{ index: 2, nb_read_frames: "1" }] });
  });
}
