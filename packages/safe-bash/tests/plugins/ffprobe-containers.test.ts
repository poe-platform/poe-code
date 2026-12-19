import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe detects ASF, MXF and compressed NUT from virtual files and stdin", async () => {
  const cases = [
    ["wmv.asf", ["wmv2", "wmav2"]],
    ["mpeg.mxf", ["mpeg2video", "pcm_s16le"]],
    ["avc.nut", ["h264", "aac"]]
  ] as const;
  const inputs = Object.fromEntries(cases.map(([name]) => [name,
    new Uint8Array(readFileSync(new URL(`../fixtures/probe-containers/${name}`, import.meta.url)))]));
  const fs = await fixture(inputs);
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    for (const [name, codecs] of cases) {
      const command = "ffprobe -v error -show_entries stream=codec_name -of json";
      for (const input of [`${command} ${name}`, `${command} - < ${name}`]) {
        const result = await shell.exec(input);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout).streams.map((stream: { codec_name: string }) => stream.codec_name), codecs);
      }
      assert.deepEqual(await readFuseFile(fs, `/work/${name}`), inputs[name]);
    }
  } finally { await shell.dispose(); }
});

test("the bundled combined media plugin also probes ASF", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/probe-containers/wmv.asf", import.meta.url)));
  const fs = await fixture({ "clip.asf": bytes });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    const result = await shell.exec("ffprobe -v error -show_entries stream=codec_name -of json clip.asf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout).streams, [{ codec_name: "wmv2" }, { codec_name: "wmav2" }]);
    assert.deepEqual(await readFuseFile(fs, "/work/clip.asf"), bytes);
  } finally { await shell.dispose(); }
});
