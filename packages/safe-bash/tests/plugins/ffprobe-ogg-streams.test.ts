import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe preserves Ogg audio stream selectors and original indexes", async t => {
  // Two simultaneous Opus serials, each with one tiny audio packet and a title.
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/probe-ogg/simultaneous.opus", import.meta.url)));
  const shell = new Shell({ fs: await fixture({ "input.ogg": bytes }), cwd: "/work" }).use(ffprobeCommands());
  t.after(() => shell.dispose());
  const args = "-show_entries stream=index,codec_name:stream_tags=title:format=nb_streams -of json";
  const inventory = [
    { index: 0, codec_name: "opus", tags: { title: "first" } },
    { index: 1, codec_name: "opus", tags: { title: "second" } }
  ];
  for (const [command, streams] of [
    [`ffprobe ${args} input.ogg`, inventory],
    [`ffprobe ${args} -select_streams a input.ogg`, inventory],
    [`ffprobe ${args} -select_streams a:0 input.ogg`, [inventory[0]]],
    [`ffprobe ${args} -select_streams a:1 input.ogg`, [inventory[1]]],
    [`ffprobe -f ogg ${args} input.ogg`, inventory],
    [`ffprobe -f ogg ${args} -select_streams a:1 - < input.ogg`, [inventory[1]]]
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.deepEqual(parsed.streams, streams);
    assert.equal(parsed.format.nb_streams, 2);
  }
});
