import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Independent FFmpeg WASM encoding of 1001 stereo PCM samples at 44100 Hz.
// Recorded packet metadata: Xing/Lavc delay 576 + 529, padding 727 - 529.
const bytes = readFileSync(new URL("./fixtures/gapless.mp3", import.meta.url));
for (const combined of [false, true]) for (const explicit of [false, true]) {
  it(`reports MP3 Skip Samples in JSON, combined=${combined}, explicit=${explicit}`, async () => {
    const args = ["-v", "error", ...(explicit ? ["-f", "mp3"] : []),
      "-show_packets", ...(combined ? ["-show_frames"] : []), "-of", "json", "/input.mp3"];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.mp3", bytes);
    let output = "";
    try {
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
      });
      expect(result.exitCode).toBe(0);
    } finally { await fs.destroy(); }
    const report = JSON.parse(output);
    const packets = combined ? report.packets_and_frames.filter((row: { type: string }) => row.type === "packet") : report.packets;
    expect(packets).toHaveLength(2);
    expect(packets[0]).toMatchObject({ pts: 0, duration: 368640, size: "835", pos: "296",
      side_data_list: [{ side_data_type: "Skip Samples", skip_samples: 1105, discard_padding: 0, skip_reason: 0, discard_reason: 0 }] });
    expect(packets[1]).toMatchObject({ pts: 368640, duration: 368640, size: "835", pos: "1131",
      side_data_list: [{ side_data_type: "Skip Samples", skip_samples: 0, discard_padding: 198, skip_reason: 0, discard_reason: 0 }] });
    if (combined) expect(report.packets_and_frames.filter((row: { type: string }) => row.type === "frame")
      .map((frame: { nb_samples: number }) => frame.nb_samples)).toEqual([47, 954]);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(report);
  });
}
