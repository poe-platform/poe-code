import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe retains selected display-matrix side data through the shell", async () => {
  const fs = await fixture({
    "rotated.mp4": readFileSync(new URL("../../../safe-bash-command-ffprobe/src/fixtures/rotation-90.mp4", import.meta.url))
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const result = await shell.exec("ffprobe -show_entries stream_side_data=rotation -of compact rotated.mp4");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "stream|side_datum/display_matrix:rotation=90\n");
  } finally { await shell.dispose(); }
});
