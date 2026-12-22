import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-cropdetect-outliers.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: the same six-frame fixture retains bounds 4:27:4:19
// as the object shrinks. Rounding the width from 24 to 16 recenters x from 4 to 8.
for (const [round, width, x] of [[2, 24, 4], [16, 16, 8]]) {
  test(`bundled cropdetect round=${round} recenters the running rectangle`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(reference.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "32x24", "-framerate", "4", "-i", "/in", "-vf",
        `cropdetect=limit=16:round=${round}:skip=0:reset=0:max_outliers=1:mode=black,metadata=mode=print`,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const lines = stderr.split("\n");
    assert.deepEqual(lines.filter(line => line.includes("crop=")).map(line => line.slice(line.indexOf("x1:"))),
      Array.from({ length: 6 }, (_, n) =>
        `x1:4 x2:27 y1:4 y2:19 w:${width} h:16 x:${x} y:4 pts:${n} t:${(n / 4).toFixed(6)}` +
        ` limit:16.000000 crop=${width}:16:${x}:4`));
    const metadata = ["x1=4", "x2=27", "y1=4", "y2=19", `w=${width}`, "h=16", `x=${x}`, "y=4", "limit=16.000000"]
      .map(field => `lavfi.cropdetect.${field}`);
    assert.deepEqual(lines.filter(line => line.includes("lavfi.cropdetect.")).map(line => line.slice(line.indexOf("lavfi.cropdetect."))),
      Array.from({ length: 6 }, () => metadata).flat());
    assert.deepEqual(lines.filter(line => line.includes("] frame:")).map(line => line.slice(line.indexOf("] ") + 2)),
      Array.from({ length: 6 }, (_, n) => `frame:${n}    pts:${n}       pts_time:${n / 4}`));
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
