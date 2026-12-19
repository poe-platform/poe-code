import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

// Independently constructed 1x1 RGB PNG, not produced by the image encoder.
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"));

it.each([
  { input: "literal", rate: undefined, duration: "0.040000" },
  { input: "pipe", rate: undefined, duration: "0.040000" },
  { input: "numbered", rate: undefined, duration: "0.040000" },
  { input: "numbered", rate: "30000/1001", duration: "0.033367" },
  { input: "literal", rate: "30000/1001", duration: "0.033367" },
  { input: "pipe", rate: "30000/1001", duration: "0.033367" }
])("reports modern image frame durations for $input at $rate", async ({ input, rate, duration }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    if (input !== "pipe") await writeFuseFile(fs, "/frame001.png", png);
    if (input === "numbered") await writeFuseFile(fs, "/frame002.png", png);
    const target = input === "pipe" ? "pipe:0" : input === "numbered" ? "/frame%03d.png" : "/frame001.png";
    const args = ["-v", "error", "-f", input === "pipe" ? "image2pipe" : "image2",
      ...(rate ? ["-framerate", rate] : []), "-show_frames", "-show_packets", "-show_entries",
      "frame=pts,pts_time,duration,duration_time,pkt_duration,pkt_duration_time:packet=pts,pts_time,duration,duration_time",
      "-of", "json", target];
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < png.length; offset += 11) yield png.subarray(offset, offset + 11);
      } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    const timing = [{ pts: 0, pts_time: "0.000000", duration: 1, duration_time: duration },
      ...(input === "numbered" ? [{ pts: 1, pts_time: duration, duration: 1, duration_time: duration }] : [])];
    const expected = { packets_and_frames: timing.flatMap(row => [
      { type: "packet", ...row }, { type: "frame", ...row }
    ]) };
    expect(JSON.parse(output)).toEqual(expected);
    if (input !== "numbered") expect(JSON.parse(evalSyncFfprobe(png, args, () => png)!)).toEqual(expected);
  } finally {
    await fs.destroy();
  }
});
