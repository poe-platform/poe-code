import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Uint8Array.from({ length: 8 * 6 * 3 }, (_, i) =>
  ((i % 8 + 2 * (Math.floor(i / 8) % 6) + Math.floor(i / 48)) % 4) * 85);
const pixels = Uint8Array.from([...input].flatMap(value => [value, value, value, 255]));
const rawInput = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x6", "-framerate", "4"];

async function encode(bytes: Uint8Array, inputOptions: string[], outputOptions: string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", ...inputOptions, "-i", "/in",
        "-fps_mode", "passthrough", "-c:v", "gif", "-pix_fmt", "gray", "-gifflags", "0",
        "-loop", "2", ...outputOptions, "/out.gif"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(bytes));
    return Buffer.from(await readFuseFile(fs, "/out.gif"));
  } finally { await fs.destroy(); }
}

function checkGif(bytes: Buffer, delays: number[]) {
  assert.equal(bytes.toString("ascii", 0, 6), "GIF89a");
  assert.equal(bytes.readUInt16LE(6), 8);
  assert.equal(bytes.readUInt16LE(8), 6);
  let offset = 13 + (bytes[10]! & 128 ? 3 * (2 << (bytes[10]! & 7)) : 0);
  const actualDelays: number[] = [];
  let loop: number | undefined;
  let frames = 0;
  // Read actual GIF extension blocks, independently of decoded frame metadata.
  while (bytes[offset] !== 0x3b) {
    const block = bytes[offset++];
    if (block === 0x21) {
      const label = bytes[offset++];
      if (label === 0xf9) actualDelays.push(bytes.readUInt16LE(offset + 2));
      if (label === 0xff && bytes.toString("ascii", offset + 1, offset + 12) === "NETSCAPE2.0") {
        loop = bytes.readUInt16LE(offset + 14);
      }
    } else {
      assert.equal(block, 0x2c, "expected an image descriptor");
      const packed = bytes[offset + 8]!;
      offset += 9 + (packed & 128 ? 3 * (2 << (packed & 7)) : 0) + 1;
      frames++;
    }
    while (bytes[offset]) offset += 1 + bytes[offset]!;
    offset++;
    assert.ok(offset < bytes.length, "GIF blocks end at a trailer");
  }
  assert.deepEqual(actualDelays, delays);
  assert.equal(loop, 2);
  assert.equal(frames, 3);
  const decoded = decodeImage(bytes, { animated: true });
  assert.equal(decoded.pages, 3);
  assert.deepEqual(decoded.data, pixels);
}

// Recorded FFmpeg 7.0.2 clocks: [0, .25, .5] seconds become [0, 3, 5]
// encoder ticks at 1:10; GIF muxing then produces [30, 20] centiseconds.
for (const option of ["-enc_time_base", "-enc_time_base:v:0"]) {
  for (const [clock, delays] of [["1:10", [30, 20, 17]], ["1:100", [25, 25, 17]], ["1:7", [29, 28, 17]]] as const) {
    test(`bundled GIF applies ${option} ${clock} before muxing`, async () => {
      checkGif(await encode(input, rawInput, [option, clock, "-final_delay", "17"]), [...delays]);
    });
  }
}

test("bundled GIF retains final packet timing and presentation gaps", async () => {
  checkGif(await encode(input, rawInput, ["-enc_time_base", "1:10"]), [30, 20, 20]);
  checkGif(await encode(input, rawInput, ["-vf", "setpts=2*PTS", "-enc_time_base", "1:10", "-final_delay", "17"]), [50, 50, 17]);
});

test("bundled GIF scopes encoder clocks and leaves copied packet timing intact", async () => {
  const gif = await encode(input, rawInput, ["-enc_time_base:a:0", "1:10", "-final_delay", "17"]);
  checkGif(gif, [25, 25, 17]);
  checkGif(await encode(gif, [], ["-c:v", "copy", "-enc_time_base", "1:10", "-final_delay", "19"]), [25, 25, 19]);
});
