import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled drawtext expands rawvideo picture type and frame numbers", async () => {
  const input = new Uint8Array(192 * 24);
  const outputs = new Map<string, Uint8Array>();
  for (const [text, expansion] of [
    ["I", ""], ["0", ""], ["%{pict_type}", ""], ["%{n}", ""], ["%{frame_num}", ""],
    ["%{pict_type}", ":expansion=normal"], ["%{pict_type}", ":expansion=none"]
  ]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "192x24", "-i", "/in",
          "-vf", `drawtext=text='${text}':fontsize=12:fontcolor=white:x=2:y=2${expansion}`,
          "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      assert.ok(output.some(value => value > 0), "text must render visible glyphs");
      outputs.set(`${text}${expansion}`, output);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally {
      await fs.destroy();
    }
  }
  assert.deepEqual(outputs.get("%{pict_type}"), outputs.get("I"));
  assert.deepEqual(outputs.get("%{n}"), outputs.get("0"));
  assert.deepEqual(outputs.get("%{frame_num}"), outputs.get("0"));
  assert.deepEqual(outputs.get("%{pict_type}:expansion=normal"), outputs.get("I"));
  assert.notDeepEqual(outputs.get("%{pict_type}:expansion=none"), outputs.get("I"));
  assert.notDeepEqual(outputs.get("I"), outputs.get("0"));
});
