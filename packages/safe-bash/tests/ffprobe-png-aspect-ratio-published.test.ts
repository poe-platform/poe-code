import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// 7x5 grayscale PNG with pHYs 4000:3000. FFprobe reports SAR 4:3, DAR 28:15.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFCAAAAACs8akEAAAACXBIWXMAAA+gAAALuAEleLzyAAAAKUlEQVR4nGMweT7Ll2FzGsPiMM49+UpXGYSOVmjfm+jC0AiRYPgAkQAAPRcP4m7YLxIAAAAASUVORK5CYII=",
  "base64"
);

for (const [x, y, sar, dar] of [
  [4000, 3000, "4:3", "28:15"],
  [1000, 3000, "1:3", "7:15"],
  [3000, 3000, "1:1", "7:5"],
  [0, 0, undefined, undefined]
] as const) {
  for (const unit of x ? [0, 1] : [undefined]) {
    test(`bundled ffprobe reports PNG aspect ratios ${sar ?? "absent"}, unit=${unit}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const bytes = unit === undefined ? Buffer.concat([png.subarray(0, 33), png.subarray(54)]) : Buffer.from(png);
      if (unit !== undefined) {
        bytes.writeUInt32BE(x, 41);
        bytes.writeUInt32BE(y, 45);
        bytes[49] = unit;
        bytes.writeUInt32BE(crc32(bytes.subarray(37, 50)), 50);
      }
      await writeFuseFile(fs, "/a.png", bytes);
      for (const forced of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          args: ["-v", "error", ...(forced ? ["-f", "image2"] : []), "-show_entries",
            "stream=width,height,sample_aspect_ratio,display_aspect_ratio:frame=width,height,sample_aspect_ratio",
            "-of", "json", "/a.png"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        const frame = { width: 7, height: 5, ...(sar ? { sample_aspect_ratio: sar } : {}) };
        assert.deepEqual(report.frames, [frame]);
        assert.deepEqual(report.streams, [{ ...frame, ...(dar ? { display_aspect_ratio: dar } : {}) }]);
      }
    });
  }
}
