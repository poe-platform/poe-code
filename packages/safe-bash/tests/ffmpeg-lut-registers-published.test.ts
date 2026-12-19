import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded with @ffmpeg/core 0.12.10, using 4x2 raw frames.
for (const [format, source, filter, expected] of [
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='val'", "00010209103280be00010209103280be00010209103280be"],
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='val+1'", "0101020a103281be00020209113280bf00010309103380be"],
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='st(0,42)'", "2a01022a10322abe002a02092a32802a00012a09102a80be"],
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='st(0,ld(0)+1)'", "0101020a103281be00020209113280bf00010309103380be"],
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='ld(0)+val'", "00010209103280be00010209103280be00010209103280be"],
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='st(0,val)+ld(0)'", "000102121032ffbe00020209203280ff00010409106480be"],
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=c0='st(0,ld(0)+1)+ld(0)'", "020102141032ffbe00040209223280ff00010609106680be"],
  ["gray", "00010209103280be", "lut=c0='val'", "00010209103280be"],
  ["gray", "00010209103280be", "lut=c0='val+1'", "0102030a113381bf"],
  ["gray", "00010209103280be", "lut=c0='st(0,42)'", "2a2a2a2a2a2a2a2a"],
  ["gray", "00010209103280be", "lut=c0='st(0,ld(0)+1)'", "0102030a113381bf"],
  ["gray", "00010209103280be", "lut=c0='ld(0)+val'", "00010209103280be"],
  ["gray", "00010209103280be", "lut=c0='st(0,val)+ld(0)'", "000204122064ffff"],
  ["gray", "00010209103280be", "lut=c0='st(0,ld(0)+1)+ld(0)'", "020406142266ffff"],
  // Isolation and native-depth checks derived from the same lookup sequence.
  ["rgb24", "00010209103280be00010209103280be00010209103280be", "lutrgb=r='st(9,ld(9)+1)':g='ld(9)+val':a='st(9,42)':enable='eq(ld(9),0)'", "0101020a103281be00020209113280bf00010309103380be"],
  ["gray16le", "0000010002000900100032008000be00", "lut=c0='st(0,ld(0)+1)'", "0100020003000a00110033008100bf00"]
] as const) {
  it(`bundled FFmpeg preserves lookup registers across frames and invocations: ${format} ${filter}`, async () => {
    const command = createFfmpegCommand();
    for (let invocation = 0; invocation < 2; invocation++) {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.raw", Buffer.from(source.repeat(2), "hex"));
        const output: Uint8Array[] = [];
        const errors: Uint8Array[] = [];
        const result = await command.execute({
          command: "ffmpeg", fs,
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x2", "-framerate", "1", "-i", "/in.raw", "-vf", filter,
            "-frames:v", "2", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(output).toString("hex"), expected.repeat(2));
        assert.equal(Buffer.concat(errors).toString(), "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/in.raw")).toString("hex"), source.repeat(2));
      } finally { await fs.destroy(); }
    }
  });
}
