import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe selects chapter fields through the shell", async () => {
  const fs = await fixture({
    "chapter.ffmeta": ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n"
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    for (const [writer, expected] of [
      ["default", "[CHAPTER]\nid=0\n[/CHAPTER]\n"],
      ["ini", "# ffprobe output\n\n[chapters.chapter.0]\nid=0\n"],
      ["xml", '<?xml version="1.0" encoding="UTF-8"?>\n<ffprobe>\n    <chapters>\n        <chapter id="0"/>\n    </chapters>\n</ffprobe>\n']
    ]) {
      const result = await shell.exec(`ffprobe -show_entries chapter=id -of ${writer} chapter.ffmeta`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  } finally { await shell.dispose(); }
});
