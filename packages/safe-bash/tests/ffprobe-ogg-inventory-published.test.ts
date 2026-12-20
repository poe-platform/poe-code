import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Shell } from "../src/shell/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";
import { fixture } from "./commands/helpers.js";

// FFmpeg 5.1.4 fixtures and FFprobe 7.0.2 reference fields. The first stream
// is shorter. The third Opus stream duplicates the second with a new Ogg serial.
for (const [file, codec, count, duration] of [
  ["two-vorbis.ogg", "vorbis", 2, "0.150000"],
  ["three-opus.ogg", "opus", 3, "0.156500"]
] as const) {
  test(`bundled ffprobe preserves the complete ${codec} inventory during automatic selection`, async t => {
    const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/probe-ogg/${file}`, import.meta.url)));
    const shell = new Shell({ fs: await fixture({ "input.ogg": bytes }), cwd: "/work" }).use(ffprobeCommands());
    t.after(() => shell.dispose());
    const streams = Array.from({ length: count }, (_, index) => ({ index, codec_name: codec, sample_rate: "48000", channels: 1 }));
    const format = { nb_streams: count, duration };
    const entries = "stream=index,codec_name,sample_rate,channels:format=nb_streams,duration";

    for (const [selector, selected] of [
      ["a:1", streams.slice(1, 2)],
      ["1", streams.slice(1, 2)],
      ["a:2", streams.slice(2, 3)],
      ["2", streams.slice(2, 3)],
      ["a:", streams],
      ["u", streams],
      ["a:u", streams],
      ["a:9", []]
    ] as const) {
      const result = await shell.exec(`ffprobe -v error -select_streams ${selector} -show_entries ${entries} -of json input.ogg`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const parsed = JSON.parse(result.stdout);
      assert.deepEqual(parsed.streams, selected, selector);
      assert.deepEqual(parsed.format, format, selector);
    }

    for (const selector of ["a:1", "a:9"]) {
      const result = await shell.exec(`ffprobe -v error -select_streams ${selector} -show_entries format=nb_streams,duration -of json input.ogg`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { format }, selector);
    }

    const piped = await shell.exec("ffprobe -v error -select_streams a:1 -show_entries stream=index,codec_name,sample_rate,channels -of json - < input.ogg");
    assert.equal(piped.exitCode, 0, piped.stderr);
    assert.deepEqual(JSON.parse(piped.stdout).streams, [streams[1]]);
  });
}
