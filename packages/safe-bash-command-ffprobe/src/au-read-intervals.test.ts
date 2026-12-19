import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFprobe N-66595-gc2b38619c0: AU PCM seeks to samples and keeps 320-sample
// packets at 8 kHz, including after seeks between original packet boundaries.
for (const channels of [1, 2]) for (const frames of [false, true]) {
  for (const [interval, samples] of [
    ["0.000062%+#1", [0]],
    ["0.000063%+#1", [1]],
    ["0.015%+#1", [120]],
    ["0.04%+#1", [320]],
    ["0.075%+#1", [600]],
    ["0.080125%+#1", []],
    ["0.015%+#3", [120, 440]],
    ["0.015%+#1,0%+#1", [120, 0]],
    ["0.015%+0.04", [120]],
    ["%+#3", [0, 320, 640]],
    ["0.015%+#0", []]
  ] as const) it(`reads AU PCM samples (${channels} channels, ${interval}, frames=${frames})`, async () => {
    const blockAlign = channels * 2;
    const bytes = Buffer.alloc(24 + 641 * blockAlign);
    [0x2e736e64, 24, bytes.length - 24, 3, 8000, channels].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.au", bytes);
    let output = "", diagnostic = "";
    try {
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 4096, maxMemoryBytes: 1048576, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", "au", "-read_intervals", interval,
          "-show_entries", frames ? "frame=pts,pkt_pos,pkt_size,nb_samples:stream=nb_read_frames" : "packet=pts,pos,size,duration:stream=nb_read_packets",
          frames ? "-count_frames" : "-count_packets", "-of", "json", "/in.au"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toMatchObject({
        [frames ? "frames" : "packets"]: samples.map(pts => ({
          pts,
          [frames ? "nb_samples" : "duration"]: Math.min(320, 641 - pts),
          [frames ? "pkt_size" : "size"]: String(Math.min(320, 641 - pts) * blockAlign),
          [frames ? "pkt_pos" : "pos"]: String(24 + pts * blockAlign)
        })),
        streams: [samples.length ? { [frames ? "nb_read_frames" : "nb_read_packets"]: String(samples.length) } : {}]
      });
    } finally { await fs.destroy(); }
  });
}

it("hashes AU payload bytes at the requested sample after an annotation", async () => {
  const bytes = Buffer.alloc(32 + 641 * 2);
  [0x2e736e64, 32, bytes.length - 32, 3, 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
  bytes.write("note", 24);
  for (let sample = 0; sample < 641; sample++) bytes.writeInt16BE(sample, 32 + sample * 2);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.au", bytes);
  let output = "", diagnostic = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", "0.015%+#1",
        "-show_data_hash", "sha256", "-show_entries", "packet=pts,pos,size,data_hash", "-of", "json", "/in.au"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output).packets).toEqual([{
      pts: 120, pos: "272", size: "640",
      data_hash: "SHA256:" + createHash("sha256").update(bytes.subarray(272, 912)).digest("hex")
    }]);
  } finally { await fs.destroy(); }
});
