import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe accepts output_format after other writer aliases", async t => {
  const wav = Buffer.from("524946462c00000057415645666d74201000000001000100401f0000803e00000200100064617461080000000000000000000000", "hex");
  const shell = new Shell({ fs: await fixture({ "tiny.wav": wav }), cwd: "/work" })
    .use(ffprobeCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("ffprobe -print_format invalid -of csv -output_format json=compact=1 -show_entries stream=index tiny.wav");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout).streams, [{ index: 0 }]);
  assert.ok(result.stdout.includes('{ "index": 0 }'));
});
