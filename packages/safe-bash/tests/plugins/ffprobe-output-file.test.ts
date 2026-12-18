import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe writes the selected report to a virtual file through the shell", async t => {
  const fs = await fixture({ "tiny.rgb": Uint8Array.of(1, 2, 3) });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  t.after(() => shell.dispose());
  const args = "-f rawvideo -video_size 1x1 -pixel_format rgb24 -show_streams -of json - < tiny.rgb";
  const baseline = await shell.exec(`ffprobe ${args}`);
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  const result = await shell.exec(`ffprobe -o result.json ${args}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/work/result.json"), new TextEncoder().encode(baseline.stdout));
});
