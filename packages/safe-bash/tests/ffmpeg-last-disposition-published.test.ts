import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseMkv } from "@poe-code/mp4-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Two AAC tracks: default, then hearing_impaired. Expectations recorded with FFmpeg 5.1.4.
const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/accessibility-audio.mkv", import.meta.url));
const source = parseMkv(input);

for (const selector of ["a:1", "1"]) {
  test(`bundled ffmpeg uses only the last disposition matching ${selector}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in.mkv", input);
    for (const [first, last, flags] of [
      ["+forced", "+comment", ["comment", "hearing_impaired"]],
      ["forced", "+hearing_impaired", ["hearing_impaired"]],
      ["0", "+forced", ["forced", "hearing_impaired"]],
      ["+default", "-comment", ["hearing_impaired"]],
      ["+comment", "-hearing_impaired", []],
      ["+forced", "comment", ["comment"]],
      ["comment", "0", []]
    ] as const) {
      // An independent first-track option must survive the repeated second-track options.
      const result = await shell.exec(`ffmpeg -y -v error -i /in.mkv -map 0:a -c copy -disposition:a:0 +forced -disposition:${selector} ${first} -disposition:${selector} ${last} /out.mkv`);
      const context = `${selector}: ${first}, ${last}`;
      assert.equal(result.exitCode, 0, `${context}: ${result.stderr}`);
      assert.equal(result.stderr, "", context);
      const output = parseMkv(Buffer.from(await readFuseFile(fs, "/out.mkv")));
      assert.deepEqual(output.tracks.map(track => Object.entries(track.disposition ?? {})
        .filter(([, enabled]) => enabled).map(([name]) => name).sort()),
      [["default", "forced"], flags], context);
      assert.deepEqual(output.tracks.map(track => track.samples.map(sample => sample.data)),
        source.tracks.map(track => track.samples.map(sample => sample.data)), context);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
  });
}

test("bundled ffmpeg resolves overlapping disposition selectors in argument order", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.mkv", input);
  for (const [options, expected] of [
    ["-disposition:a +forced -disposition:1 +comment", [["default", "forced"], ["comment", "hearing_impaired"]]],
    ["-disposition:1 +comment -disposition:a +forced", [["default", "forced"], ["forced", "hearing_impaired"]]],
    ["-disposition 0 -disposition:a +forced", [["default", "forced"], ["forced", "hearing_impaired"]]]
  ] as const) {
    const result = await shell.exec(`ffmpeg -y -v error -i /in.mkv -map 0:a -c copy ${options} /out.mkv`);
    assert.equal(result.exitCode, 0, `${options}: ${result.stderr}`);
    assert.equal(result.stderr, "", options);
    const output = parseMkv(Buffer.from(await readFuseFile(fs, "/out.mkv")));
    assert.deepEqual(output.tracks.map(track => Object.entries(track.disposition ?? {})
      .filter(([, enabled]) => enabled).map(([name]) => name).sort()), expected, options);
    assert.deepEqual(output.tracks.map(track => track.samples.map(sample => sample.data)),
      source.tracks.map(track => track.samples.map(sample => sample.data)), options);
  }
});
