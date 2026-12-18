import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe selects escaped metadata names through the shell", async () => {
  const fs = await fixture({
    "tags.ffmeta": ";FFMETADATA1\nfoo:bar=Colon\nfoo,bar=Comma\ntitle=Hidden\n"
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const result = await shell.exec("ffprobe -show_entries 'format_tags=foo\\:bar,foo\\,bar' -of json tags.ffmeta");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { format: { tags: { "foo:bar": "Colon", "foo,bar": "Comma" } } });
  } finally { await shell.dispose(); }
});
