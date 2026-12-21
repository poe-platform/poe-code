import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ccrepack preserves gray frames and timestamps through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(Array.from({ length: 48 * 48 * 5 }, (_, i) =>
    (13 * (i % 48) + 29 * (Math.floor(i / 48) % 48) + 37 * Math.floor(i / (48 * 48))) % 256));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "48x48", "-framerate", "4", "-i", "/in", "-vf", "ccrepack,showinfo",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  const frames = stderr.split("\n").filter(line => line.includes("] n:"));
  assert.equal(frames.length, 5, stderr);
  for (const [index, frame] of frames.entries()) {
    const fields = frame.slice(frame.indexOf("] ") + 2).split(/\s+/).filter(Boolean);
    assert.equal(fields[1], String(index));
    assert.equal(fields[3], String(index));
    assert.equal(fields[4], `pts_time:${index / 4}`);
  }
  assert.equal(reserved, 0);
});
