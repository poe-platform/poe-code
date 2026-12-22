import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled showfreqs delay gives both channels a defined DC reference", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.alloc(32 * 4);
  for (let offset = 0; offset < input.length; offset += 4) {
    input.writeInt16LE(8192, offset);
    input.writeInt16LE(-8192, offset + 2);
  }
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "showfreqs=size=32x32:rate=250:win_size=32:overlap=0:data=delay:mode=dot:ascale=lin",
      "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 32 * 32 * 4);
  // Linear amplitude mapping places normalized delays 1/4 and 3/4 at rows 23 and 7.
  for (let y = 0; y < 32; y++) {
    const expected = y === 23 ? [255, 0, 0, 255] : y === 7 ? [0, 128, 0, 255] : [0, 0, 0, 0];
    assert.deepEqual([...output.subarray(y * 128, y * 128 + 4)], expected);
  }
});
