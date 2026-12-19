import { parseAudio } from "@poe-code/audio-ast";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Two 1152-sample encoded frames, trimmed to 1001 playback samples by LAME.
const bytes = new Uint8Array(417 * 3);
for (let offset = 0; offset < bytes.length; offset += 417) bytes.set([255, 251, 144, 0], offset);
bytes.set(new TextEncoder().encode("Xing"), 36);
const view = new DataView(bytes.buffer);
view.setUint32(40, 3);
view.setUint32(44, 2);
view.setUint32(48, bytes.length);
bytes.set(new TextEncoder().encode("LAME"), 52);
const trim = (576 << 12) | 727;
bytes.set([trim >>> 16, trim >>> 8 & 255, trim & 255], 73);

for (const packets of [false, true]) {
  it(`reports encoded Xing duration with packets=${packets}`, async () => {
    const args = ["-v", "error", "-show_streams", "-show_format",
      ...(packets ? ["-show_packets"] : []), "-show_entries",
      "stream=duration_ts,duration,start_pts,start_time:format=duration,bit_rate:packet=duration",
      "-of", "json", "/input.mp3"];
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
    expect(report.streams[0]).toMatchObject({
      duration_ts: 737280, duration: "0.052245", start_pts: 353600, start_time: "0.025057"
    });
    expect(report.format).toMatchObject({ duration: "0.052245", bit_rate: "191559" });
    if (packets) expect(report.packets.map((packet: { duration: number }) => packet.duration)).toEqual([368640, 368640]);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(report);
    expect(parseAudio(bytes).streams[0]).toMatchObject({ samples: 1001, duration: 1001 / 44100 });
  });
}
