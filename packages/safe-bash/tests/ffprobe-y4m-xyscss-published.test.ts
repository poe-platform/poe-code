import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg n7.0.2 geometry: legacy chroma applies only without an explicit C tag.
for (const [width, height, tags, pixFmt, size] of [
  [3, 3, "XYSCSS=422P10", "yuv422p", 21],
  [3, 3, "XYSCSS=411", "yuv411p", 15],
  [4, 2, "XYSCSS=411", "yuv411p", 12],
  [5, 3, "XYSCSS=411", "yuv411p", 27],
  [3, 3, "C420jpeg XYSCSS=411", "yuv420p", 17],
  [3, 3, "XYSCSS=411 C420jpeg", "yuv420p", 17],
  [3, 3, "C411 XYSCSS=444", "yuv411p", 15],
  [3, 3, "XYSCSS=444 C411", "yuv411p", 15]
] as const) {
  test(`bundled ffprobe preserves both ${width}x${height} packets for ${tags}`, async () => {
    const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F25:1 Ip A1:1 ${tags}\n`);
    const input = Buffer.concat([header,
      ...[128, 129].flatMap(value => [Buffer.from("FRAME\n"), Buffer.alloc(size, value)])]);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands({ limits: {
      maxInputBytes: input.length, maxOutputBytes: 2048, timeoutMs: 1000
    } }));
    try {
      await writeFuseFile(fs, "/in.y4m", input);
      const result = await shell.exec("ffprobe -v error -count_packets -show_entries " +
        "stream=pix_fmt,width,height,nb_read_packets:packet=pos,size -of json /in.y4m");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), {
        streams: [{ pix_fmt: pixFmt, width, height, nb_read_packets: "2" }],
        packets: [0, 1].map(index => ({
          pos: String(header.length + 6 + index * (size + 6)), size: String(size)
        })),
        programs: [], stream_groups: []
      });
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
