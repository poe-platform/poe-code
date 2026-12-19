import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 APNG copy: 4x2 canvas, three patches, restore-to-previous
// disposal on the green patch, 100/200/300 ms delays and one play.
const input = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000040000000208060000007fa87d63" +
  "000000086163544c0000000300000001b9ea8a560000001a6663544c00000000" +
  "000000040000000200000000000000000001000a00007588d713000000124944" +
  "4154789c63f8cfc0f01f1933a00b00000f210ff10437c69f0000001a6663544c" +
  "00000001000000020000000200000000000000000001000502004a4d136b0000" +
  "00126664415400000002789c6360f80f8530060043ce07f9de6827d90000001a" +
  "6663544c00000003000000020000000200000002000000000003000a0000bc1d" +
  "0f9c000000146664415400000004789c636060f8ff1f82a10c003fd207f97134" +
  "76450000000049454e44ae426082", "hex");
const pixels = Buffer.from(
  "ff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ff" +
  "00ff00ff00ff00ffff0000ffff0000ff00ff00ff00ff00ffff0000ffff0000ff" +
  "ff0000ffff0000ff0000ffff0000ffffff0000ffff0000ff0000ffff0000ffff", "hex");

function chunks(bytes: Buffer, type: string): Buffer[] {
  const found: Buffer[] = [];
  assert.deepEqual(bytes.subarray(0, 8), input.subarray(0, 8));
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    assert.ok(offset + length + 12 <= bytes.length);
    if (bytes.toString("ascii", offset + 4, offset + 8) === type) {
      found.push(bytes.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  return found;
}

for (const codec of ["copy", "apng"]) {
  test(`bundled FFmpeg writes all APNG frames with -c:v ${codec}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in.apng", input);
      const result = await shell.exec(`ffmpeg -v error -y -i /in.apng -c:v ${codec} -plays 2 -f apng /out.apng`);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out.apng"));
      const animation = chunks(output, "acTL");
      assert.equal(animation.length, 1);
      assert.equal(animation[0]!.readUInt32BE(0), 3);
      // Stream copy preserves the source acTL; encoding uses the requested plays.
      assert.equal(animation[0]!.readUInt32BE(4), codec === "copy" ? 1 : 2);
      const decoded = await shell.exec("ffmpeg -v error -i /out.apng -fps_mode passthrough -pix_fmt rgba -f rawvideo /out.rgba");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")), pixels);
      if (codec === "copy") {
        assert.deepEqual(chunks(output, "fcTL").map(chunk =>
          chunk.readUInt16BE(20) * 1000 / chunk.readUInt16BE(22)), [100, 200, 300]);
        assert.deepEqual(chunks(output, "fcTL").map(chunk => chunk.subarray(4)),
          chunks(input, "fcTL").map(chunk => chunk.subarray(4)));
        assert.deepEqual(Buffer.concat(chunks(output, "IDAT")), Buffer.concat(chunks(input, "IDAT")));
        assert.deepEqual(chunks(output, "fdAT").map(chunk => chunk.subarray(4)),
          chunks(input, "fdAT").map(chunk => chunk.subarray(4)));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.apng")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("bundled APNG stream copy retains the output byte limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { maxOutputBytes: 32 } }));
  try {
    await writeFuseFile(fs, "/in.apng", input);
    const result = await shell.exec("ffmpeg -v error -y -i /in.apng -c:v copy -plays 2 -f apng pipe:1");
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /output limit exceeded/);
    assert.ok(Buffer.byteLength(result.stdout) <= 32);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
