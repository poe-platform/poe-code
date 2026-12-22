import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=vividlight.
const blended = inflateSync(Buffer.from("eJyVlEFEw1Ecx7+HDjvEqMMOsUN0iIgRI5YYMRGJRCYmkyRJkmQSk5GRmIhIxIjRYZQdokOzQ4ekQ4cdOiRdii679O33Xpf3fou/Xf6//3vP7+d9vr/v7wHxIglgvGRDynzDG00T+rY/JMyUyRwwf0XeAJmaHMQKNOejhzYlaRahtWez6N18lTB1To4Bs5dkCUhX5WAob1NGDmxIkF/AyoP5715/kZA6tbWmL8gMMFeRxcBuy+wN79uUONkElu7JFrpWH2UreWxTJs/IHphrAtGdT7M3uPdjQoysA4u35Duw3JAyiSObMnFig1wTwXiNzvHuOserdY5X1Xj4By+y9WYW/blvEypkGVi4Jp+ArFzzTxYXDxqPGi+r8aDxqPEyGg8ajxovrfGg8ajx5jQegs3tt0nq+W2Ser4LbT23TVLPb5O4yXdhwXxdF4rcfptEbq9NRm6vTUZul8PK7XJYuV0XW7ndIbVyuy62cushK2oXIkyNF9V4dY1HjRfReGWNR40X1ng5jUeNF9J43pCaa3pvkHWTHjLqN6QdTw8ZEYhXDMSjxisE4lHj5dvxAs39CxzA/uQ=", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [filter, plane] of [
  ["tblend=all_mode=vividlight", -1],
  ["tblend=all_mode=23", -1],
  ["tblend=c0_mode=vividlight", 0],
  ["tblend=c2_mode=23", 2],
  ["tblend=all_mode=vividlight+0", -1],
  ["sendcmd=c='0 tblend all_mode vividlight',tblend", -1],
  ["sendcmd=c='0 tblend all_mode 23',tblend", -1]
] as const) {
  test(`tblend applies adjacent-frame vividlight with ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input.subarray(768));
    for (let frame = 0; frame < 2; frame++) {
      for (let component = 0; component < 3; component++) {
        if (plane !== -1 && component !== plane) continue;
        const start = frame * 768 + component * 256;
        blended.copy(expected, start, start, start + 256);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.equal(reserved, 0);
  });
}

test("vividlight converts packed alpha before blending", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from([50, 30, 212, 120, 120, 180, 60, 130]));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
      "-video_size", "1x1", "-framerate", "4", "-i", "/in", "-vf", "tblend=all_mode=vividlight",
      "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  // GBR ordering; swscale converts packed alpha 130 to planar alpha 131.
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from([50, 164, 37, 123]));
});
