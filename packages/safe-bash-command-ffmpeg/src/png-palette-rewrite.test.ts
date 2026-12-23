import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 retains these authored colors and alpha values in 8-bit indexed output.
const palette = Uint8Array.from([31, 19, 7, 31, 19, 7, 117, 177, 209, 160, 0, 54]);
const width = 9, height = 3;

async function rewrite(input: Uint8Array, options: string[], target = "/out.png", sync = false) {
  const volume = Volume.fromJSON({ "/in.png": Buffer.from(input) });
  const args = ["-v", "error", "-y", "-i", "/in.png", "-frames:v", "1", "-c:v", "png",
    ...options, "-f", target === "pipe:1" ? "image2pipe" : "image2", target];
  const stdout: Uint8Array[] = [];
  let stderr = "";
  if (sync) {
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  } else {
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
  }
  return target === "pipe:1" ? Buffer.concat(stdout)
    : volume.readFileSync(target.includes("%") ? "/out1.png" : target) as Buffer;
}

for (const depth of [1, 2, 4, 8]) {
  for (const alpha of [[], [0, 1], [0, 1, 127, 254]]) {
    const colors = palette.subarray(0, depth === 1 ? 6 : 12);
    const transparency = alpha.length ? Uint8Array.from(alpha.slice(0, colors.length / 3)) : undefined;
    const data = Uint8Array.from({ length: width * height * 4 }, (_, offset) => {
      const index = Math.floor(offset / 4) * 3 % (colors.length / 3);
      return offset % 4 === 3 ? transparency?.[index] ?? 255 : colors[index * 3 + offset % 4]!;
    });
    const input = encodeImage({ width, height, data, format: "png", channels: 4, space: "srgb",
      depth: "uchar", density: 72, hasAlpha: !!transparency,
      pngPalette: { bytes: colors, depth, ...(transparency ? { transparency } : {}) }
    }, { format: "png", pngPreserveColormap: true }).data;
    for (const filter of ["", "copy", "hflip"]) {
      it(`retains ${depth}-bit PNG palette with ${alpha.length} alpha entries through ${filter || "rewrite"}`, async () => {
        assert.deepEqual([...input.subarray(24, 26)], [depth, 3]);
        const png = await rewrite(input, [...(filter ? ["-vf", filter] : []), "-pix_fmt", "pal8"]);
        assert.deepEqual([...png.subarray(24, 26)], [8, 3]);
        const decoded = decodeImage(png);
        assert.deepEqual([...decoded.pngPalette!.bytes.subarray(0, colors.length)], [...colors]);
        const expected = filter === "hflip" ? Uint8Array.from(data, (_, offset) => {
          const pixel = Math.floor(offset / 4);
          return data[(Math.floor(pixel / width) * width + width - 1 - pixel % width) * 4 + offset % 4]!;
        }) : data;
        assert.deepEqual(decoded.data, expected);
      });
    }
  }
}

const input = Buffer.from("89504e470d0a1a0a0000000d49484452000000090000000302030000003c64cde50000000c504c54451f13071f130775b1d1a000362425d29d0000000474524e5300017ffe40f3b68f0000001449444154789c63b0b4646078f2e400c3e4c90d00176c04a1de1a54120000000049454e44ae426082", "hex");
for (const target of ["/out.png", "/out%d.png", "pipe:1"]) {
  for (const format of ["pal8", "rgba"]) {
    it(`writes indexed source as ${format} to ${target}`, async () => {
      const png = await rewrite(input, ["-pix_fmt", format], target);
      assert.deepEqual([...png.subarray(24, 26)], [8, format === "pal8" ? 3 : 6]);
      assert.deepEqual(decodeImage(png).data, decodeImage(input).data);
    });
  }
}
it("retains the source palette in synchronous PNG output", async () => {
  const png = await rewrite(input, [], "/out%d.png", true);
  assert.deepEqual([...png.subarray(24, 26)], [8, 3]);
  assert.deepEqual(decodeImage(png).data, decodeImage(input).data);
});

it("replaces the retained palette when converting through RGBA back to pal8", async () => {
  const png = await rewrite(input, ["-vf", "format=rgba,format=pal8"]);
  assert.deepEqual([...png.subarray(24, 26)], [8, 3]);
  const rgba = await rewrite(input, ["-pix_fmt", "rgba"]);
  const expected = await rewrite(rgba, ["-pix_fmt", "pal8"]);
  assert.deepEqual(decodeImage(png).data, decodeImage(expected).data);
});

it("retains each numbered input frame's own palette through hflip", async () => {
  const original = decodeImage(input);
  const data = Uint8Array.from(original.data, (value, offset) => offset % 4 === 3 ? value : 255 - value);
  const second = encodeImage({ ...original, data,
    pngPalette: { ...original.pngPalette!, bytes: Uint8Array.from(palette, value => 255 - value) }
  }, { format: "png", pngPreserveColormap: true }).data;
  const volume = Volume.fromJSON({ "/in1.png": input, "/in2.png": Buffer.from(second) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-i", "/in%d.png", "-vf", "hflip", "-pix_fmt", "pal8", "/out%d.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  for (const [index, source] of [input, second].entries()) {
    const png = volume.readFileSync(`/out${index + 1}.png`) as Buffer;
    assert.deepEqual([...png.subarray(24, 26)], [8, 3]);
    const expected = await rewrite(source, ["-vf", "hflip", "-pix_fmt", "pal8"]);
    assert.deepEqual(decodeImage(png).data, decodeImage(expected).data);
  }
});
