import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, format: string, dimensions: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const errors: Uint8Array[] = [];
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", dimensions, "-framerate", "4", "-i", "/in.raw", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    return Buffer.from(await readFuseFile(fs, "/out.raw"));
  } finally {
    await fs.destroy();
  }
}

// Recorded from FFmpeg n7.0.2 vf_deflicker.c using binary32 arithmetic.
// Expected luma is full depth; every subsampled chroma byte must remain unchanged.
for (const [depth, width, height, count, size, mode, corrected] of [
  [10, 4, 2, 3, 2, "am",
    "01005b00b5000f016801c2011c0276026401a701e9012b026e02b002f2023503230256028902bc02ef02220355038803"],
  [10, 5, 3, 1, 5, "am",
    "00000a0014001e00290033003d00470051005c00660070007a0084008f00"],
  [10, 5, 3, 1, 5, "hm",
    "000000000000000000000000000000000000000000000000000000000000"],
  [10, 5, 3, 1, 5, "qm",
    "000017002e0044005b0072008900a000b600cd00e400fb00120128013f01"],
  [10, 5, 3, 3, 5, "qm",
    "01003b007600b000eb00250160019a01d5010f024a028402bf02f9023403c500ea000e01330158017d01a101c601eb010f02340259027e02a202c70259017a019a01ba01da01fb011b023b025b027c0216003600560076009700"],
  [10, 5, 3, 7, 2, "hm",
    "010042008300c400050146018701c80109024a028c02cd020e034f0390030201320162019201c201f301230253028302b302e302130343037303a403d801040230025c028802b402e0020c03380364031e004a007600a200ce00340367039a03cd030200350068009b00ce000101340167019a01cd01000254009100ce000b0148018401c101fe013b027802b502f2022e036b03a8032e015b018801b501e2010f023b0268029502c202ef021c03490375031f0069029c02cf020203350368039b03ce030300360069009c00cf0002013501"],
  [16, 4, 2, 3, 2, "am",
    "0100e30ec51da72c883b6a4a4c592e68cc3ac745c350bf5bba66b671b27cad874b5aba62296b9873077c7684e58c5495"],
  [16, 5, 3, 1, 5, "am",
    "0000b0015f030f05bf066f081f0ace0b7e0d2e0fde108e123d14ed159d17"],
  [16, 5, 3, 1, 5, "hm",
    "000000000000000000000000000000000000000000000000000000000000"],
  [16, 5, 3, 1, 5, "qm",
    "0000c5038b07510b160fdc12a116671a2c1ef221b7257d29422d0831cd34"],
  [16, 5, 3, 3, 5, "qm",
    "01003b0c7618b024eb30253d5f499a55d4610e6e497a8386be92f89e32aba32d2936af3e3647bc4f4258c9604f69d5715c7ae282698bef93759cfca41b39703ec6431b49714ec6531c59715ec6631c69716ec7731c79727ec783"],
  [16, 5, 3, 7, 2, "hm",
    "0100c50a89154d20112bd5359a405e4b2256e660aa6b6e763281f78bbb9630351f3f0f49fe52ee5cdd66cd70bc7aab849b8e8a987aa269ac59b648c02666b06f3b79c582508cda95659fefa87ab204bc8fc519cfa4d82ee2b9eb0f700977047efe84f88bf392ed99e7a0e2a7dcaed6b5d1bccbc3c5cac0d19a95979c93a390aa8cb189b886bf82c67fcd68006507610e5e155a1c572332c37dcac8d113d9ff024a0a9511e0182b207627c12e0c36573da244ed4be10e5017bf1f2e289d300c397b41ea495952c85a3763a66b1574847cf384"]
] as const) {
  test(`bundled deflicker retains YUV420 ${depth}-bit precision (${width}x${height}, ${count} frames, ${mode}, window ${size})`, async () => {
    const format = `yuv420p${depth}le`;
    const lumaSize = width * height * 2;
    const chromaSize = Math.ceil(width / 2) * Math.ceil(height / 2) * 2;
    const frameSize = lumaSize + 2 * chromaSize;
    const input = Buffer.alloc(count * frameSize);
    for (let frame = 0; frame < count; frame++) {
      let offset = frame * frameSize;
      for (const [plane, length] of [lumaSize, chromaSize, chromaSize].entries()) {
        for (let i = 0; i < length / 2; i++) {
          const value = 1 + (i * 17 + plane * 43 + frame * 91) * (depth === 16 ? 127 : 3) % (2 ** depth - 2);
          input.writeUInt16LE(value, offset);
          offset += 2;
        }
      }
    }
    const expected = Buffer.from(input);
    const luma = Buffer.from(corrected, "hex");
    assert.equal(luma.length, count * lumaSize);
    for (let frame = 0; frame < count; frame++) {
      expected.set(luma.subarray(frame * lumaSize, (frame + 1) * lumaSize), frame * frameSize);
    }
    for (const bypass of [0, 1]) {
      const output = await run(input, format, `${width}x${height}`, `deflicker=size=${size}:mode=${mode}:bypass=${bypass}`);
      assert.deepEqual(output, bypass ? input : expected);
    }
  });
}

for (const [depth, maximum, corrected] of [[10, 1023, 204], [16, 65535, 249]] as const) {
  test(`bundled deflicker clips ${depth}-bit luma while preserving chroma low bits`, async () => {
    const samples = [100, 100, 100, maximum, 17, 513, maximum, maximum, maximum, maximum, 19, 511];
    const input = Buffer.alloc(samples.length * 2);
    samples.forEach((value, index) => input.writeUInt16LE(value, index * 2));
    const expected = Buffer.from(input);
    for (let i = 0; i < 3; i++) expected.writeUInt16LE(corrected, i * 2);
    assert.deepEqual(await run(input, `yuv420p${depth}le`, "2x2", "deflicker=size=2:mode=am"), expected);
  });
}
