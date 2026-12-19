import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled signalstats prints all differences before bit depths on every frame", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Uint8Array.from([16, 128, 128, 48, 132, 132].flatMap(value =>
    Array<number>(16 * 16).fill(value)));
  const report = `frame:0    pts:0       pts_time:0
lavfi.signalstats.YMIN=16
lavfi.signalstats.YLOW=16
lavfi.signalstats.YAVG=16
lavfi.signalstats.YHIGH=16
lavfi.signalstats.YMAX=16
lavfi.signalstats.UMIN=128
lavfi.signalstats.ULOW=128
lavfi.signalstats.UAVG=128
lavfi.signalstats.UHIGH=128
lavfi.signalstats.UMAX=128
lavfi.signalstats.VMIN=128
lavfi.signalstats.VLOW=128
lavfi.signalstats.VAVG=128
lavfi.signalstats.VHIGH=128
lavfi.signalstats.VMAX=128
lavfi.signalstats.SATMIN=0
lavfi.signalstats.SATLOW=0
lavfi.signalstats.SATAVG=0
lavfi.signalstats.SATHIGH=0
lavfi.signalstats.SATMAX=0
lavfi.signalstats.HUEMED=180
lavfi.signalstats.HUEAVG=180
lavfi.signalstats.YDIF=0
lavfi.signalstats.UDIF=0
lavfi.signalstats.VDIF=0
lavfi.signalstats.YBITDEPTH=1
lavfi.signalstats.UBITDEPTH=1
lavfi.signalstats.VBITDEPTH=1
frame:1    pts:1       pts_time:0.25
lavfi.signalstats.YMIN=48
lavfi.signalstats.YLOW=48
lavfi.signalstats.YAVG=48
lavfi.signalstats.YHIGH=48
lavfi.signalstats.YMAX=48
lavfi.signalstats.UMIN=132
lavfi.signalstats.ULOW=132
lavfi.signalstats.UAVG=132
lavfi.signalstats.UHIGH=132
lavfi.signalstats.UMAX=132
lavfi.signalstats.VMIN=132
lavfi.signalstats.VLOW=132
lavfi.signalstats.VAVG=132
lavfi.signalstats.VHIGH=132
lavfi.signalstats.VMAX=132
lavfi.signalstats.SATMIN=5
lavfi.signalstats.SATLOW=5
lavfi.signalstats.SATAVG=5
lavfi.signalstats.SATHIGH=5
lavfi.signalstats.SATMAX=5
lavfi.signalstats.HUEMED=225
lavfi.signalstats.HUEAVG=225
lavfi.signalstats.YDIF=32
lavfi.signalstats.UDIF=4
lavfi.signalstats.VDIF=4
lavfi.signalstats.YBITDEPTH=2
lavfi.signalstats.UBITDEPTH=2
lavfi.signalstats.VBITDEPTH=2
`;
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format yuv444p -video_size 16x16 -framerate 4 -i /in -vf signalstats,metadata=mode=print:file=/tags -vsync 0 -pix_fmt yuv444p -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), report);
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
