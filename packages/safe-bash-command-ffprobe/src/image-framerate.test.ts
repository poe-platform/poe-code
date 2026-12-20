import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { parseImageFrameRate } from "./image-framerate.js";
import { evalSyncFfprobe } from "./media.js";

// Independently constructed 1x1 RGB PNG, not encoded by the image implementation.
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"));

for (const input of ["literal", "pipe", "numbered", "detected"] as const) {
  it.each([
    { rate: "23.976", expectedRate: "2997/125", timeBase: "125/2997", duration: "0.041708" },
    { rate: "30000/1001", timeBase: "1001/30000", duration: "0.033367" },
    { rate: "24000/1001", timeBase: "1001/24000", duration: "0.041708" },
    { rate: "film", expectedRate: "24/1", timeBase: "1/24", duration: "0.041667" },
    { rate: "ntsc", expectedRate: "30000/1001", timeBase: "1001/30000", duration: "0.033367" },
    { rate: undefined, timeBase: "1/25", duration: "0.040000" }
  ])(`honors image framerate $rate for ${input} input`, async ({ rate, expectedRate = rate ?? "25/1", timeBase, duration }) => {
    const fs = createMemoryFuseFileSystem();
    if (input !== "pipe") await writeFuseFile(fs, "/frame001.png", png);
    const target = input === "pipe" ? "pipe:0" : input === "numbered" ? "/frame%03d.png" : "/frame001.png";
    const args = ["-v", "error", ...(input === "detected" ? [] : ["-f", input === "pipe" ? "image2pipe" : "image2"]),
      ...(rate ? ["-framerate", rate] : []), "-show_streams", "-show_packets", "-show_frames", "-show_format", "-of", "json", target];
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
    await fs.destroy();
    expect(result.exitCode, diagnostic).toBe(0);
    const probe = JSON.parse(output);
    expect(probe.streams).toHaveLength(1);
    expect(probe.streams[0]).toMatchObject({
      r_frame_rate: expectedRate, avg_frame_rate: expectedRate, time_base: timeBase, duration
    });
    expect(probe.format.duration).toBe(duration);
    expect(probe.packets_and_frames).toHaveLength(2);
    expect(probe.packets_and_frames[0]).toMatchObject({ type: "packet", pts: 0, pts_time: "0.000000", duration: 1, duration_time: duration });
    const frame = probe.packets_and_frames[1];
    expect(frame).toMatchObject({ type: "frame", pts: 0, pts_time: "0.000000" });
    expect(frame.duration ?? frame.pkt_duration).toBe(1);
    expect(frame.duration_time ?? frame.pkt_duration_time).toBe(duration);
    if (input !== "numbered") {
      const sync = evalSyncFfprobe(png, args, () => png);
      expect(sync).toBeDefined();
      expect(JSON.parse(sync!)).toEqual(probe);
    }
  });
}

it.each(["0.0", "-0.5", "23.9.76", "23.976/0", "Infinity", "NaN", "9007199254740992.5"])(
  "rejects invalid image framerate %s", rate => {
    expect(() => parseImageFrameRate(rate)).toThrow();
  }
);
