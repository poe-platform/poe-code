import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe emits chapter CSV through the shell", async () => {
  const fs = await fixture({
    "chapters.ffmeta": ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n"
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const result = await shell.exec("ffprobe -show_chapters -of csv chapters.ffmeta");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "chapter,0,1/1000,0,0.000000,1000,1.000000,One\n");
  } finally { await shell.dispose(); }
});
