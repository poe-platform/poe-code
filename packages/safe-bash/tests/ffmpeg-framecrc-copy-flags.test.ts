import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independently encoded H.264 MP4 with no edit list. stss marks only the
// first sample as sync; slice types in decode order are I, P, B, B, P, B.
const input = readFileSync(new URL("./fixtures/ffmpeg-bframes-noedit.mp4", import.meta.url));
// Recorded FFmpeg 7.0.2 packet rows, including native flag formatting.
const expected = [
  "0,          0,        200,      100,      724, 0x699af9ef",
  "0,        100,        500,      100,       27, 0x7a220a91, F=0x0",
  "0,        200,        300,      100,       19, 0x48c209b1, F=0x0",
  "0,        300,        400,      100,       16, 0x2415068c, F=0x0",
  "0,        400,        700,      100,       51, 0x508e1a2e, F=0x0",
  "0,        500,        600,      100,       16, 0x256a06af, F=0x0"
];

for (const format of ["framecrc", "framemd5", "framehash"]) {
  test(`bundled FFmpeg preserves copied B-frame packet flags for ${format}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-copyts", "-i", "/in.mp4", "-c:v", "copy", "-f", format, "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      assert.ok(output.includes("#tb 0: 1/1000\n"), output);
      const rows = output.trim().split("\n").filter(line => !line.startsWith("#"));
      if (format === "framecrc") {
        assert.deepEqual(rows, expected);
      } else {
        assert.deepEqual(rows.map(line => line.split(",").slice(0, 5)),
          expected.map(line => line.split(",").slice(0, 5)));
        assert.ok(rows.every(line => line.split(",").length === 6), output);
        assert.ok(!output.includes("F="), output);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    } finally { await fs.destroy(); }
  });
}
