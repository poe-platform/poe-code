import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded from FFmpeg n7.0.2 vf_hue.c create_chrominance_lut arithmetic:
// 90 degrees uses (cos, sin) = (0, 65536); 45 degrees uses (46341, 46341).
// Three 4x2 frames, input byte i = (23*i+7)%256. Y remains byte-identical.
for (const [format, frameBytes, quarterTurn, eighthTurn] of [
  ["yuv420p", 12, "071e354c637a91a813fcbfd61b324960778ea5bcffe8d3ea2f465d748ba2b9d0ebd4e7fe", "071e354c637a91a85ffffa651b324960778ea5bcffff61812f465d748ba2b9d0ffff7d9e"],
  ["yuv422p", 16, "071e354c637a91a8e5ceb7a0bfd6ed04778ea5bcd3ea0118755e47302f465d74e7fe152c435a718805eed7c09fb6cde4", "071e354c637a91a8f4f4f43f6586a612778ea5bcd3ea01183f3f3f3f4f6f90b0e7fe152c435a71883ff4f4f4ed587999"],
  ["yuv444p", 24, "071e354c637a91a889725b442d16ffe8bfd6ed041b3249602f465d748ba2b9d0614a331c05eed7c0e7fe152c435a7188576e859cb3cae1f839220bf4ddc6af980f263d546b8299b0", "071e354c637a91a8b3b3b3000000b3b3a6c7e753739400202f465d748ba2b9d0b3b3000000b3b3b3dfff6b8bac173858576e859cb3cae1f8000000b3b3b3b3b36283a30f2f507091"]
] as const) {
  for (const source of ["/in.raw", "pipe:0"]) {
    test(`bundled ffmpeg rotates ${format} hue from ${source} without changing luma`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Uint8Array.from({ length: frameBytes * 3 }, (_, i) => (23 * i + 7) % 256);
      try {
        if (source === "/in.raw") await writeFuseFile(fs, source, input);
        for (const [filter, expected] of [
          ["null", input],
          ["hue=h=0", input],
          ["hue=h=90", Buffer.from(quarterTurn, "hex")],
          ["hue=h=45", Buffer.from(eighthTurn, "hex")],
          ["hue=H=0.7853981633974483", Buffer.from(eighthTurn, "hex")]
        ] as const) {
          const errors: Uint8Array[] = [];
          let reserved = 0;
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x2", "-framerate", "4", "-i", source, "-vf", filter,
              "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "pipe:0") {
                for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
              }
            })(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, 0, `${filter}: ${Buffer.concat(errors).toString()}`);
          assert.equal(reserved, 0, "command releases its memory reservation");
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from(expected), filter);
        }
        if (source === "/in.raw") assert.deepEqual(await readFuseFile(fs, source), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}

test("bundled ffmpeg clips rotated chroma and retains it through a downstream filter", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.raw", Buffer.from("000febff00ff80bf00ff8077", "hex"));
    for (const [filter, expected] of [
      ["hue=h=90", "000febffff01808900ff80bf"],
      ["hue=h=-90", "000febff00ff8077ff018041"],
      ["hue=h=90,negate=components=y", "fff01400ff01808900ff80bf"],
      ["hue=h=90:s=0", "000febff8080808080808080"]
    ]) {
      const result = await shell.exec(`ffmpeg -y -v error -f rawvideo -pixel_format yuv444p -video_size 2x2 -i /in.raw -vf ${filter} -pix_fmt yuv444p -f rawvideo /out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected, filter);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
