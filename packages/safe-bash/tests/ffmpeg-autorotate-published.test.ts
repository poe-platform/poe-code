import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg accepts explicit autorotation and rotates each YUV plane", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // One 4x2 YUV420P frame. A 90-degree display override rotates pixels counterclockwise.
  const input = Uint8Array.from({ length: 12 }, (_, i) => i);
  const expected = Uint8Array.from([3, 7, 2, 6, 1, 5, 0, 4, 9, 8, 11, 10]);
  await writeFuseFile(fs, "/in", input);
  let stderr = "", checks = 0, reserved = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg",
    ...createCommandArguments(["-y", "-f", "rawvideo", "-video_size", "4x2",
      "-pixel_format", "yuv420p", "-display_rotation", "90", "-autorotate", "-i", "/in",
      "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"]),
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), expected);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);
});
