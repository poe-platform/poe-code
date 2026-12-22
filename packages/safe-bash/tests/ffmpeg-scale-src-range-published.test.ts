import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "../../safe-bash-command-ffmpeg-wasm/src/fixtures/scale-src-range.json" with { type: "json" };

test("bundled scale honors both source ranges for untagged YUV420P", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  for (const range of [0, 1]) {
    const args = ["-y", ...fixture.args];
    args[args.indexOf("-vf") + 1] = `scale=12:12:src_range=${range}`;
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex[range]!, "hex"));
  }
});
