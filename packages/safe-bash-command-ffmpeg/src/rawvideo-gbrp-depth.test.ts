import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";

function fixture(depth: number, littleEndian: boolean) {
  const bytes = Buffer.alloc(144);
  for (let frame = 0; frame < 3; frame++) {
    for (let plane = 0; plane < 3; plane++) {
      for (let pixel = 0; pixel < 8; pixel++) {
        const value = (frame * 8 + pixel) & (1 << ((plane + 1) % 3)) ? 2 ** depth - 1 : 0;
        const offset = frame * 48 + (plane * 8 + pixel) * 2;
        if (littleEndian) bytes.writeUInt16LE(value, offset);
        else bytes.writeUInt16BE(value, offset);
      }
    }
  }
  return bytes;
}

async function run(input: Buffer, format: string, pipe: boolean, options: Parameters<typeof createFfmpegCommand>[0] = {}, copy = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in",
      ...(copy ? ["-c:v", "copy"] : ["-vf", "null"]), "-fps_mode", "passthrough",
      "-pix_fmt", "rgb48le", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      if (pipe) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
    })(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const depth of [9, 10, 12, 14, 16]) {
  for (const endian of ["le", "be"]) {
    const format = `gbrp${depth}${endian}`;
    for (const pipe of [false, true]) {
      it(`converts three ${format} frames from ${pipe ? "13-byte stdin chunks" : "a file"} to RGB48`, async () => {
        const result = await run(fixture(depth, endian === "le"), format, pipe);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.output.length, 144);
        for (let pixel = 0; pixel < 24; pixel++) {
          for (let channel = 0; channel < 3; channel++) {
            assert.equal(result.output.readUInt16LE((pixel * 3 + channel) * 2), pixel & (1 << channel) ? 65535 : 0);
          }
        }
      });
    }
  }
}

for (const limits of [{ maxFrames: 2 }, { maxSamplesPerTrack: 2 }, { maxInputBytes: 143 },
  { maxOutputBytes: 143 }, { maxMemoryBytes: 1 }, { maxPixelsPerFrame: 7 }]) {
  it(`enforces GBRP depth limits before replacing output: ${JSON.stringify(limits)}`, async () => {
    const result = await run(fixture(10, true), "gbrp10le", true, { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Resource limit exceeded/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("retains a final partial GBRP16 packet only for stream copy", async () => {
  const input = Buffer.concat([fixture(16, false), Buffer.from([1, 2, 3])]);
  const copied = await run(input, "gbrp16be", true, {}, true);
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.deepEqual(copied.output, input);
  const decoded = await run(input, "gbrp16be", true);
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.output.length, 144);
});

it("accounts for the RGB48 working frame before allocating it", () => {
  const input = fixture(10, true).subarray(0, 48);
  assert.throws(() => parseRawVideo(input, "4x2", "gbrp10le", 4,
    new MediaBudgetTracker({ maxMemoryBytes: 79 })), /maxMemoryBytes/);
});

// Recorded with FFmpeg 7.0.2: 4x2, three frames, null, RGB48LE output.
// Non-endpoint samples expose truncation through an 8-bit intermediate.
for (const [depth, expected] of [
  [
    9,
    "ddba8912b36602052e5d58b1a74fd3a7fdfb4d9a79f22346f2e49e3cc890172f43876ddbbc79e8d1922562c40e1c3870dbb6870eb16200012c5956ada54bd1a3fbf74b9677ee2142f0e09c38c68c152b41836bd7ba75e6cd902160c00c18366cd9b2850aaf5e7efd2a5554a9a347cf9ff9f3499275ea1f3eeedc9a34c48813273f7f69d3b871e4c98e1d5ebc0a143468"
  ],
  [
    10,
    "575d42094c33a0828b2e9658e9a7d453df7d33cd1e7928a37cf2679e72c88517b0c3bbedcf3cfae8c4121862030e0e3876db61876cb18000abacb5d6c925f4d1fefb124b3df708215c70471c5146a59590419a6beebad966e49038e0238c2db6565941054b2f9f7e8a2a9554e8a3d34fde7932c91d75279f7bee669a71c48413afbfbae9ce38f9e4c30e175e020a0d34"
  ],
  [
    12,
    "59975002d44caaa0a00b2556faa9f114755f4bb3411ec6689bbc92271772ecc5e330677b3ccf333ab8848dd88443088ed776dee1522c28802eeba33578897ff4f33ec992cffd4448199c100795516aa56110e55abaaeb11936640bb80223866d55565cc1d00ba55facca2115f668fdd3711e47724dddc227977b9ee61331e884eeef633a388e3ff9b44389978002044d"
  ],
  [
    14,
    "d425940034132828e80288157c2a3c05dc17d02c9007301a242fe409841c7831380cd81ecc338c0e2c212036e0108023b55d7438154b0960c83a694d5d621c3dbd4fb164703f11520567c541655459691944b956ad6b6d460d59016ec148615b96955570f682ea97a9724a853e9afd749e87929c5177f289e69ea579468c3aa1f97b9a8e8ea34d7eee90e2a5a2804293"
  ],
  [
    16,
    "75092500cd040a0aba0062059f0a4f01f705340be4018c06c90b790221075e0c0e03b607f30ca3034b08880d3804e0086d171d0ec5120218b20e5a139718470fef132c19dc0f8414c11971101915561a0611ae15eb1a9b114316801b3012d8166525151cbd20fa25aa1c52218f263f1de7212427d41d7c22b927691e11234e28fe1ea623e328931f3b2478292820d024"
  ]
] as const) {
  it(`preserves ${depth}-bit interior samples in either byte order`, async () => {
    for (const endian of ["le", "be"]) {
      const input = Buffer.alloc(144);
      for (let sample = 0; sample < 72; sample++) {
        const value = (sample * 149 + 37) % 2 ** depth;
        if (endian === "le") input.writeUInt16LE(value, sample * 2);
        else input.writeUInt16BE(value, sample * 2);
      }
      const result = await run(input, `gbrp${depth}${endian}`, false);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.toString("hex"), expected);
    }
  });
}

it("releases scaler scratch space between GBRP frames", () => {
  const document = parseRawVideo(fixture(10, true), "4x2", "gbrp10le", 4,
    new MediaBudgetTracker({ maxMemoryBytes: 448 }));
  assert.equal(document.tracks[0]!.decodedVideoFrames!.length, 3);
});
