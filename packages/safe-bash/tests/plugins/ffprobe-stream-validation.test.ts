import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { getDefaultMediaRegistry } from "safe-bash-command-ffprobe/media";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe applies stream tag validation through the shell", async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
  const wav = getDefaultMediaRegistry().astPlugins.find(plugin => plugin.formatName === "wav")!;
  const probe = wav.probe(bytes);
  const fs = await fixture({ "input.wav": bytes });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands({ asts: [{ ...wav,
    async probeRecords() {
      return { ...probe, streams: [{ ...probe.streams[0]!, tags: { title: "a\udcffb" } }] };
    }
  }] }));
  try {
    const failed = await shell.exec("ffprobe -show_entries stream_tags=title -of json=sv=fail input.wav");
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, /Invalid UTF-8/);
    assert.deepEqual(JSON.parse(failed.stdout), { streams: [{ tags: {} }] });
    const replaced = await shell.exec("ffprobe -show_entries stream_tags=title -of 'json=sv=replace:svr=?' input.wav");
    assert.equal(replaced.exitCode, 0, replaced.stderr);
    assert.deepEqual(JSON.parse(replaced.stdout), { streams: [{ tags: { title: "a?b" } }] });
  } finally { await shell.dispose(); }
});
