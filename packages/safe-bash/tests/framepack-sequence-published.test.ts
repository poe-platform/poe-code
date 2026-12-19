import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

it("bundled ffmpeg preserves all eight frame-sequential views and their timing", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const views = [0, 1].map(side => Array.from({ length: 4 }, (_, frame) =>
      Buffer.from(Array.from({ length: 72 }, (_, sample) => (side * 103 + frame * 29 + sample * 17 + 3) % 256))));
    await writeFuseFile(fs, "/left", Buffer.concat(views[0]!));
    await writeFuseFile(fs, "/right", Buffer.concat(views[1]!));
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y",
        ...["/left", "/right"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "yuv420p",
          "-video_size", "8x6", "-framerate", "4", "-i", path]),
        "-filter_complex", "[0:v][1:v]framepack=format=frameseq[v]", "-map", "[v]",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "framehash", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/8"));
    assert.ok(lines.includes("#dimensions 0: 8x6"));
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
      views[0]!.flatMap((_, frame) => views.map(view => view[frame]!)).map((frame, index) =>
        ["0", String(index), String(index), "1", "72", createHash("sha256").update(frame).digest("hex")]));
  } finally {
    await fs.destroy();
  }
});
