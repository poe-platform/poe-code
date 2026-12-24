import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2-static: two identical 8x8 YUV420P packets at 2 fps.
const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
const hex = "00000000  00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f ................\n"
  + "00000010  10 11 12 13 14 15 16 17 18 19 1a 1b 1c 1d 1e 1f ................\n"
  + "00000020  20 21 22 23 24 25 26 27 28 29 2a 2b 2c 2d 2e 2f  !\"#$%&'()*+,-./\n"
  + "00000030  30 31 32 33 34 35 36 37 38 39 3a 3b 3c 3d 3e 3f 0123456789:;<=>?\n"
  + "00000040  40 41 42 43 44 45 46 47 48 49 4a 4b 4c 4d 4e 4f @ABCDEFGHIJKLMNO\n"
  + "00000050  50 51 52 53 54 55 56 57 58 59 5a 5b 5c 5d 5e 5f PQRSTUVWXYZ[\\]^_\n";

for (const dump of [true, false]) {
  test(`bundled ffmpeg -hex ${dump ? "prints packet bytes with -dump" : "preserves output without -dump"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
    const context = {
      command: "ffmpeg",
      args: ["-y", ...(dump ? ["-dump"] : []), "-hex", "-f", "rawvideo", "-video_size", "8x8",
        "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    };
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute(context);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(stderr.split("stream #0:\n").length - 1, dump ? 2 : 0, stderr);
    assert.equal(stderr.split("00000000  ").length - 1, dump ? 2 : 0, stderr);
    if (dump) {
      const records = ["0.000", "0.500"].map(time =>
        `stream #0:\n  keyframe=1\n  duration=0.500\n  dts=${time}  pts=${time}\n  size=96\n${hex}`).join("");
      // Encoder diagnostics can interleave even inside a packet-dump line.
      let position = 0;
      for (const character of records) {
        position = stderr.indexOf(character, position);
        assert.notEqual(position, -1, stderr);
        position++;
      }
    }
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);

    if (dump) {
      stderr = "";
      const limited = await createFfmpegCommand({ limits: { maxOutputBytes: 100 } }).execute(context);
      assert.notEqual(limited.exitCode, 0);
      assert.ok(stderr.includes("limit exceeded"), stderr);
      assert.equal(reserved, 0);

      const reason = new Error("cancel packet hex dump");
      await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }),
        error => error === reason);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
      assert.equal(reserved, 0);
    }
  });
}
