import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independently encoded six-frame H.264 MP4, with unsigned composition offsets
// [200, 400, 100, 100, 300, 100] in a 1/1000 clock. The edit starts at media time
// 200; the adjacent fixture removes only the edit list. FFmpeg 7.0.2 confirms
// these timestamps and compressed-packet checksums.
const packetPts = [0, 300, 100, 200, 500, 400];
const packetSizes = [724, 27, 19, 16, 51, 16];
const packetChecksums = ["0x699af9ef", "0x7a220a91", "0x48c209b1", "0x2415068c", "0x508e1a2e", "0x256a06af"];

for (const copy of [true, false]) {
  test(`bundled FFmpeg applies MP4 edits exactly once to ${copy ? "copied packets" : "decoded frames"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let editedPayloads: string[][] | undefined;
    try {
      for (const [fixture, copyts, startAtZero, shift] of [
        ["edit", true, false, 0], ["edit", false, false, 0],
        ["noedit", true, false, 200], ["noedit", true, true, 0]
      ] as const) {
        const input = readFileSync(new URL(`./fixtures/ffmpeg-${fixture}-h264.mp4`, import.meta.url));
        await writeFuseFile(fs, "/in.mp4", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y", ...(copyts ? ["-copyts"] : []),
            ...(startAtZero ? ["-start_at_zero"] : []), "-i", "/in.mp4",
            ...(copy ? ["-c:v", "copy"] : ["-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-c:v", "rawvideo", "-pix_fmt", "yuv420p"]),
            "-f", "framecrc", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
        assert.ok(output.includes("#tb 0: 1/1000\n"), output);
        const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim()));
        assert.deepEqual(rows.map(row => row.slice(1, 4).map(Number)),
          packetPts.map((pts, index) => copy
            ? [index * 100 - 200 + shift, pts + shift, 100]
            : [index * 100 + shift, index * 100 + shift, 100]));
        const payloads = rows.map(row => row.slice(4, 6));
        if (copy) assert.deepEqual(payloads, packetSizes.map((size, index) => [String(size), packetChecksums[index]]));
        if (editedPayloads) assert.deepEqual(payloads, editedPayloads);
        else editedPayloads = payloads;
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
      }
    } finally { await fs.destroy(); }
  });
}
