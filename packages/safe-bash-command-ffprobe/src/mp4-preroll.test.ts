import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded native ffprobe for color=c=yellow:s=32x24:r=10:d=1,
// stream-copied with -ss 0.2 -t 0.3: five packets, three displayed frames.
const bytes = readFileSync(new URL("./fixtures/mp4-ast/h264-preroll.mp4", import.meta.url));
const frameTimes = ["0.000000", "0.100000", "0.200000"];
const packetTimes = ["-0.200000", "-0.100000", ...frameTimes];

for (const route of ["file", "stdin", "sync"]) {
  for (const mode of ["frames", "counts", "combined"]) {
    it(`excludes MP4 preroll from displayed frames (${route}, ${mode})`, async () => {
      const args = ["-v", "error", "-count_frames", "-count_packets", "-of", "json", "-show_entries",
        "stream=nb_frames,nb_read_frames,nb_read_packets" + (mode === "counts" ? "" : ":frame=pts_time") +
          (mode === "combined" ? ":packet=pts_time" : ""), route === "stdin" ? "pipe:0" : "/trim.mp4"];
      let output = "", diagnostic = "";
      if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes)!;
      else {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/trim.mp4", bytes);
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { if (route === "stdin") yield bytes; } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(diagnostic).toBe("");
      }
      const probe = JSON.parse(output);
      expect(probe.streams).toEqual([{ nb_frames: "5", nb_read_packets: "5", nb_read_frames: "3" }]);
      if (mode === "frames") expect(probe.frames).toEqual(frameTimes.map(pts_time => ({ pts_time })));
      if (mode === "counts") expect(probe.frames).toBeUndefined();
      if (mode === "combined") {
        expect(probe.packets_and_frames.filter((row: { type: string }) => row.type === "packet"))
          .toEqual(packetTimes.map(pts_time => ({ type: "packet", pts_time })));
        expect(probe.packets_and_frames.filter((row: { type: string }) => row.type === "frame"))
          .toEqual(frameTimes.map(pts_time => ({ type: "frame", pts_time })));
      }
    });
  }
}
