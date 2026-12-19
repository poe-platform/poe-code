import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Hashes from an independent FFmpeg 7 arithmetic model, qualified against
// FFmpeg 5.1.4 WASM with its double-state arithmetic. They cover every stereo
// sample: the distinct odd-tail sum order must persist in later frame history.
const references = [
  [8000, "s16p",
    "8eafa4c4a0e913ffa01eb1d14a74c3bb120498d73618a97a287c5fafbdedf14f",
    "4d20d7726f14351ee84ac0cfcdafb3f0b489e296339f7a13a72321f8615fcff0"],
  [8000, "fltp",
    "e7d469e0f3772aca966108380cc45f1b439928797251c6fd0296d580cdf0150f",
    "86f516e7cdefceece19aaa2b8abfa7ac87a0fea9fd3316407d8b0123c4609d81"],
  [8000, "dblp",
    "a941209b10237d939e69c4c725c3f3089a2d0627d53201fe12ac36eb8684eb79",
    "7de746384ebfc349759181ca18aba2d63f3f3d5e3f8320e3752d44f071b5985d"],
  [48000, "s16p",
    "45638b4eeb3b49600486cda861dbde6918dcbcd4186652c8eea275039b206289",
    "2e8119bb8a5111f3ccddf8a908ac1693447dcea116f71d55db52a9849bfa3d29"],
  [48000, "fltp",
    "513e9ab6eb74522e5407a48238963c19ef466b4281e9e9393fe98ce4967d2c46",
    "5c065c024f9a0be85b89e53cbb3dcf031195cd57241403101d3ad6cfad75d24c"],
  [48000, "dblp",
    "401c1a6bc21006f54cdb76d52ca4e4f535447027b241aac93366b4e772dfbe8c",
    "4c21d141d623b3f973f5193a9e597dffbfcd91079143887ab192580028f4e916"]
] as const;

for (const [rate, format, oddHash, evenHash] of references) {
  for (const even of [false, true]) {
    test(`bundled highpass preserves ${format} history at ${rate} Hz with ${even ? "even" : "odd"} frames`, async () => {
      const input = Buffer.alloc((even ? 1024 : 1031) * 16);
      for (let i = 0; i < input.length / 16; i++) {
        for (let channel = 0; channel < 2; channel++) {
          const value = ((i * 53 + channel * 71) % 509 - 254) / 4096 + (channel === 0 ? 0.02 : -0.01);
          input.writeDoubleLE(value, (i * 2 + channel) * 8);
        }
      }
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      try {
        await writeFuseFile(fs, "/in", input);
        const filter = `aformat=sample_fmts=${format},asetnsamples=n=${even ? 128 : 127}:p=0,highpass=f=400:t=q:w=0.7:p=2`;
        const result = await shell.exec(`ffmpeg -v error -y -f f64le -ar ${rate} -ac 2 -i /in -af '${filter}' -f f64le /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, input.length);
        assert.equal(createHash("sha256").update(output).digest("hex"), even ? evenHash : oddHash);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
