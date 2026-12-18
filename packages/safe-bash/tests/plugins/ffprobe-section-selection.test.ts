import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe resolves nested and parent chapter selections", async () => {
  const fs = await fixture({
    "chapter.ffmeta": ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n"
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const tags = await shell.exec("ffprobe -show_entries chapter_tags=title -of json chapter.ffmeta");
    assert.equal(tags.exitCode, 0, tags.stderr);
    assert.deepEqual(JSON.parse(tags.stdout), { chapters: [{ tags: { title: "One" } }] });
    const chapters = await shell.exec("ffprobe -show_entries chapters -of json chapter.ffmeta");
    assert.equal(chapters.exitCode, 0, chapters.stderr);
    assert.deepEqual(JSON.parse(chapters.stdout), { chapters: [{
      id: 0, time_base: "1/1000", start: 0, start_time: "0.000000",
      end: 1000, end_time: "1.000000", tags: { title: "One" }
    }] });
    const empty = await shell.exec("ffprobe -show_entries chapter_tags= -of json chapter.ffmeta");
    assert.equal(empty.exitCode, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout), {});
  } finally { await shell.dispose(); }
});
