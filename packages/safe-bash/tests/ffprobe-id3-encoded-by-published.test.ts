import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseAudio } from "../src/audio-ast.js";
import { Shell } from "../src/shell/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";
import { fixture } from "./commands/helpers.js";

const recorded = JSON.parse(readFileSync(new URL("./fixtures/id3-encoded-by.json", import.meta.url), "utf8"));

for (const row of recorded.cases) test(`bundled ffprobe exposes ID3v2.${row.version} encoded_by`, async t => {
  const bytes = Buffer.from(row.id3Hex + recorded.audioHex, "hex");
  assert.deepEqual(parseAudio(bytes).tags, row.tags);
  const shell = new Shell({ fs: await fixture({ "in.mp3": bytes }), cwd: "/work" }).use(ffprobeCommands());
  t.after(() => shell.dispose());
  for (const selection of ["format_tags", "format_tags=encoded_by"]) {
    for (const input of ["in.mp3", "-f mp3 in.mp3", "pipe:0 < in.mp3"]) {
      const result = await shell.exec(`ffprobe -v error -show_entries ${selection} -of json ${input}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), { format: { tags: row.tags } });
    }
  }
});
