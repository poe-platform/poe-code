import assert from "node:assert/strict";
import { it } from "node:test";
import { crc32 } from "node:zlib";
import { Volume } from "memfs";
import sharp from "sharp";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const colors = [0, 51, 102, 153, 204, 255];
const input = Uint8Array.from(colors.flatMap(value => Array<number>(8 * 8 * 3).fill(value)));
const pixels = Uint8Array.from(colors.flatMap(value => Array.from({ length: 8 * 8 }, () => [value, value, value, 255]).flat()));

// FFmpeg 7.0.2: APNG final_delay uses seconds; zero retains the preceding interval.
for (const [value, fraction] of [
  [undefined, [1, 4]], ["1/2", [1, 2]], ["2", [2, 1]], ["0", [1, 4]], ["0.5", [1, 2]]
] as const) {
  it(`APNG final_delay=${value} changes only the last frame timing`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(input) });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "8x8", "-framerate", "4", "-i", "/in",
        "-fps_mode", "passthrough", "-c:v", "apng", "-pix_fmt", "rgb24", "-plays", "2",
        ...(value === undefined ? [] : ["-final_delay", value]), "-f", "apng", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const bytes = volume.readFileSync("/out") as Buffer;
    const decoded = await inspectAnimation(bytes);
    assert.deepEqual(decoded.delays, [...Array.from({ length: 5 }, () => [1, 4]), fraction]);
    assert.equal(decoded.plays, 2);
    assert.deepEqual(decoded.pixels, pixels);
  });
}

it("synchronous APNG output accepts rational final_delay with an inferred format", async () => {
  const gif = encodeImage({ width: 8, height: 48, channels: 4, format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true, data: pixels },
    { format: "gif", pageHeight: 8, delay: 250 }).data;
  const volume = Volume.fromJSON({ "/in.gif": Buffer.from(gif) });
  assert.equal(evalSyncFfmpeg([
    "-y", "-i", "/in.gif", "-c:v", "apng", "-final_delay", "1/2", "/out.apng"
  ], undefined, path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
  (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  const decoded = await inspectAnimation(volume.readFileSync("/out.apng") as Buffer);
  assert.deepEqual(decoded.delays, [...Array.from({ length: 5 }, () => [1, 4]), [1, 2]]);
  assert.deepEqual(decoded.pixels, pixels);
});

for (const value of ["-1", "65536", "1/0", "1/2/3", "bad", ""]) {
  it(`rejects invalid APNG final_delay=${value} before replacing output`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(input), "/out": "keep" });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "8x8", "-i", "/in", "-final_delay", value, "-f", "apng", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes); } }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.match(Buffer.concat(errors).toString(), /final_delay/);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

// Decode each full-canvas PNG independently with libpng, including all chunk CRCs.
async function inspectAnimation(bytes: Buffer) {
  const delays: number[][] = [];
  const frames: Buffer[][] = [];
  let header: Buffer = Buffer.alloc(0), end: Buffer = Buffer.alloc(0), plays = 0;
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const chunk = bytes.subarray(offset, offset + size + 12);
    const type = chunk.toString("ascii", 4, 8);
    assert.equal(chunk.readUInt32BE(8 + size), crc32(chunk.subarray(4, 8 + size)), `${type} CRC`);
    if (type === "IHDR") header = chunk;
    if (type === "IEND") end = chunk;
    if (type === "acTL") { assert.equal(chunk.readUInt32BE(8), 6); plays = chunk.readUInt32BE(12); }
    if (type === "fcTL") {
      delays.push([chunk.readUInt16BE(28), chunk.readUInt16BE(30)]);
      frames.push([bytes.subarray(0, 8), header]);
    }
    if (type === "IDAT") frames.at(-1)!.push(chunk);
    if (type === "fdAT") {
      const data = Buffer.alloc(size + 8);
      data.writeUInt32BE(size - 4);
      data.write("IDAT", 4);
      chunk.copy(data, 8, 12, 8 + size);
      data.writeUInt32BE(crc32(data.subarray(4, size + 4)), size + 4);
      frames.at(-1)!.push(data);
    }
    offset += size + 12;
  }
  const decoded = await Promise.all(frames.map(frame => sharp(Buffer.concat([...frame, end])).ensureAlpha().raw().toBuffer()));
  return { delays, plays, pixels: new Uint8Array(Buffer.concat(decoded)) };
}
