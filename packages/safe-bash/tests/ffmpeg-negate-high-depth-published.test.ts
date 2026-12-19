import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 Wasm input/output for one 4x4 YUV444P10LE frame.
const input10 = Buffer.from(
  "17005100a100070183011502bd027b034f00390139024f037b00bd01150383000702a10351011703f300e502ed000b033f018903e9015f00eb028d0145001303f701f100010027036302b5011d019b002f00d90399036f035b035d037503a303", "hex");
const inverted10 = Buffer.from(
  "e803ae035e03f8027c02ea0142018400b003c602c601b00084034202ea007c03f8015e00ae02e8000c031a011203f400c00276001602a00314017202ba03ec0008020e03fe03d8009c014a02e2026403d003260066009000a400a2008a005c00", "hex");
const input16 = Buffer.alloc(96);
const edges = [0, 1, 255, 256, 32767, 32768, 65534, 65535];
for (let sample = 0; sample < 48; sample++) {
  input16.writeUInt16LE(edges[(sample + Math.floor(sample / 16)) % edges.length]!, sample * 2);
}

for (const [format, depth, planeWords, input] of [
  ["yuv444p10le", 10, [16, 16, 16], input10],
  ["yuv444p16le", 16, [16, 16, 16], input16],
  ["yuv420p10le", 10, [16, 4, 4], Buffer.concat([
    input10.subarray(0, 32), input10.subarray(32, 40), input10.subarray(64, 72)
  ])]
] as const) {
  test(`bundled negate preserves ${format} sample depth and component selection`, async () => {
    for (const [filter, planes] of [
      ["negate", [0, 1, 2]],
      ["negate=components=y", [0]],
      ["negate=components=u", [1]],
      ["negate=components=v", [2]],
      ["negate=negate_alpha=1", [0, 1, 2]],
      ["null", []],
      ["negate=components=none", []],
      ["negate=enable=0", []],
      ["negate,negate", []]
    ] as const) {
      const expected = Buffer.from(input);
      let offset = 0;
      for (const [plane, words] of planeWords.entries()) {
        for (let word = 0; word < words; word++, offset += 2) {
          if ((planes as readonly number[]).includes(plane)) {
            expected.writeUInt16LE(2 ** depth - 1 - input.readUInt16LE(offset), offset);
          }
        }
      }
      if (format === "yuv444p10le" && filter === "negate") assert.deepEqual(expected, inverted10);
      assert.deepEqual(await run(input, format, filter), expected, filter);
      // Both entry points share the filter implementation; smoke-check graph routing.
      if (filter === "negate" || filter === "negate=components=u") {
        assert.deepEqual(await run(input, format, filter, true), expected, `graph ${filter}`);
      }
    }
  });
}

async function run(input: Buffer, format: string, filter: string, graph = false): Promise<Buffer> {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x4",
        "-framerate", "1", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
        "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}
