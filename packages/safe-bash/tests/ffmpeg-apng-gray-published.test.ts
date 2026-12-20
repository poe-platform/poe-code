import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["gray", "rgba"]) {
  test(`bundled ffmpeg preserves ${format} APNG storage and every frame's pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stderr: Uint8Array[] = [];
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
      signal: AbortSignal.timeout(10000)
    };
    const gray = format === "gray";
    const frames = gray ? 6 : 3, channels = gray ? 1 : 4, plays = gray ? 0 : 3;
    const input = Uint8Array.from({ length: frames * 8 * 6 * channels }, (_, index) => {
      const pixel = Math.floor(index / channels), frame = Math.floor(pixel / 48);
      return (13 * (pixel % 8) + 29 * Math.floor(pixel % 48 / 8) + 37 * frame + 53 * (index % channels)) % 256;
    });
    try {
      await writeFuseFile(fs, "/in", input);
      const command = createFfmpegCommand();
      const result = await command.execute({ ...context, args: [
        "-v", "info", "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", "/in",
        "-vf", gray ? "null" : "setpts=N*(N+1)/2", "-fps_mode", "passthrough",
        "-c:v", "apng", "-pix_fmt", format, "-plays", String(plays), "-f", "apng", "/out"
      ] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const bytes = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.equal(bytes.readUInt32BE(16), 8);
      assert.equal(bytes.readUInt32BE(20), 6);
      assert.equal(bytes[24], 8);
      assert.equal(bytes[25], gray ? 0 : 6);
      const delays: number[][] = [];
      let animation: number[] | undefined;
      for (let offset = 8; offset < bytes.length;) {
        const size = bytes.readUInt32BE(offset), type = bytes.toString("ascii", offset + 4, offset + 8);
        if (type === "acTL") animation = [bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12)];
        if (type === "fcTL") delays.push([bytes.readUInt16BE(offset + 28), bytes.readUInt16BE(offset + 30)]);
        offset += size + 12;
      }
      assert.deepEqual(animation, [frames, plays]);
      assert.deepEqual(delays, gray ? Array.from({ length: frames }, () => [1, 4]) : [[1, 4], [1, 2], [1, 2]]);
      const decoded = await command.execute({ ...context, args: [
        "-v", "error", "-ignore_loop", "1", "-i", "/out", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/decoded"
      ] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.deepEqual(await readFuseFile(fs, "/decoded"), input);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally {
      await fs.destroy();
    }
  });
}
