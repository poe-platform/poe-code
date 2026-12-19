import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorlevels } from "./colorlevels.js";
import { parseRawVideo } from "./rawvideo.js";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Three 4x2 frames, retaining low bits in every component.
const fixtures = {
  "rgb48le": "25009e001701a4001d01960123019c011502a2011b02940221029a021303a002190392031f03980311049e03170490041d0496040f059c0415058e051b0594050d069a0513068c06190692060b07980611078a0717079007090896070f08880815088e08070994080d09860913098c09050a92090b0a840a110a8a0a030b900a090b820b0f0b880b010c8e0b070c800c",
  "rgba64le": "25009e0017019001a4001d0196010f0223019c0115028e02a2011b0294020d0321029a0213038c03a002190392030b041f03980311048a049e031704900409051d0496040f0588059c0415058e0507061b0594050d0686069a0513068c060507190692060b078407980611078a070308170790070908820896070f088808010915088e080709800994080d098609ff0913098c09050a7e0a92090b0a840afd0a110a8a0a030b7c0b900a090b820bfb0b0f0b880b010c7a0c8e0b070c800cf90c"
};

async function render(input: Buffer, format: string, filter: string, stdin: boolean,
  limits: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const volume = Volume.fromJSON({ "/in": input });
  const output: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(limits), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x2",
      "-framerate", "4", "-i", stdin ? "pipe:0" : "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdin) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
    })(),
    stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, output: Buffer.concat(output), stderr };
}

for (const [format, hex] of Object.entries(fixtures)) {
  const stride = format === "rgb48le" ? 6 : 8;
  for (const stdin of [false, true]) {
    for (const filter of ["null", "colorlevels", "colorlevels=romin=1:romax=0"]) {
      it(`preserves all three ${format} frames through ${filter} from ${stdin ? "13-byte stdin chunks" : "a file"}`, async () => {
        const input = Buffer.from(hex, "hex");
        const expected = Buffer.from(input);
        if (filter.includes("romin")) {
          for (let offset = 0; offset < expected.length; offset += stride) {
            expected.writeUInt16LE(65535 - input.readUInt16LE(offset), offset);
          }
        }
        const result = await render(input, format, filter, stdin);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.output, expected);
      });
    }
  }
  it(`retains ${format} precision through chained inversions and a disabled filter`, async () => {
    const input = Buffer.from(hex, "hex");
    const result = await render(input, format,
      "colorlevels=romin=1:romax=0,colorlevels=romin=1:romax=0,colorlevels=gomax=0:enable=0", false);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, input);
  });
}

for (const [limit, value] of [["maxFrames", 2], ["maxInputBytes", 143], ["maxOutputBytes", 143]] as const) {
  it(`keeps the ${limit} bound for 16-bit colorlevels`, async () => {
    const result = await render(Buffer.from(fixtures.rgb48le, "hex"), "rgb48le", "colorlevels", true,
      { limits: { [limit]: value } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit), result.stderr);
  });
}

for (const format of ["rgb48le", "rgba64le"]) {
  it(`maps ${format} endpoint samples without quantization`, async () => {
    const channels = format === "rgb48le" ? 3 : 4;
    const values = [0, 1, 255, 256, 32767, 32768, 65534, 65535];
    const input = Buffer.alloc(8 * channels * 2);
    for (const [pixel, value] of values.entries()) {
      for (let channel = 0; channel < channels; channel++) input.writeUInt16LE(value, (pixel * channels + channel) * 2);
    }
    const expected = Buffer.from(input);
    for (let offset = 0; offset < input.length; offset += channels * 2) expected.writeUInt16LE(65535 - input.readUInt16LE(offset), offset);
    const result = await render(input, format, "colorlevels=romin=1:romax=0", false);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, expected);
  });
}

it("finds 16-bit extrema independently for each frame", async () => {
  const input = Buffer.alloc(3 * 8 * 8);
  const expected = Buffer.from(input);
  for (let frame = 0; frame < 3; frame++) {
    for (let pixel = 0; pixel < 8; pixel++) {
      for (let channel = 0; channel < 4; channel++) {
        const offset = (frame * 8 + pixel) * 8 + channel * 2;
        input.writeUInt16LE(1000 * frame + 100 * channel + pixel % 2 * 128, offset);
        expected.writeUInt16LE(pixel % 2 * 65535, offset);
      }
    }
  }
  const result = await render(input, "rgba64le",
    "colorlevels=rimin=-1:rimax=-1:gimin=-1:gimax=-1:bimin=-1:bimax=-1:aimin=-1:aimax=-1", true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected);
});

for (const format of ["rgb48le", "rgba64le"] as const) {
  it(`admits both ${format} output buffers before allocating them`, async t => {
    const frame = parseRawVideo(Buffer.from(fixtures[format], "hex"), "4x2", format, 4,
      new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames![0]!;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 256 + frame.native!.pixels.byteLength + frame.data.byteLength - 1 });
    const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
    await assert.rejects(colorlevels([frame], "", format, budget), /maxMemoryBytes/);
    assert.equal(arrays.mock.callCount(), 0);
  });
}

it("checks the CPU budget inside a 16-bit frame", async t => {
  const frame = parseRawVideo(Buffer.from(fixtures.rgb48le, "hex"), "4x2", "rgb48le", 4,
    new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames![0]!;
  const limits = { maxCpuMs: Infinity };
  const budget = new MediaBudgetTracker(limits);
  const check = budget.checkCpu.bind(budget);
  let calls = 0;
  t.mock.method(budget, "checkCpu", () => {
    if (++calls === 4) limits.maxCpuMs = -1;
    check();
  });
  await assert.rejects(colorlevels([frame], "romin=1:romax=0", "rgb48le", budget), /maxCpuMs/);
});
