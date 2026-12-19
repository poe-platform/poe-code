import assert from "node:assert/strict";
import test from "node:test";
import { wavAst } from "@poe-code/mp4-ast";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const maxMemoryBytes of [1, 65536]) test(`bundled ffprobe admits replacement with memory limit ${maxMemoryBytes}`, async t => {
  const fs = createMemoryFuseFileSystem();
  let closed = false;
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands({
    limits: { maxMemoryBytes }, asts: [{ ...wavAst(), async probeRecords() {
      return { streams: [], chapters: [], async close() { closed = true; }, format: {
        filename: "/input", nb_streams: 0, nb_programs: 0, nb_stream_groups: 0,
        format_name: "wav", format_long_name: "WAV", start_time: "0", probe_score: 100,
        tags: { title: "\udcff\udcfe" }
      } };
    } }]
  }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", Uint8Array.of(0));
  const result = await shell.exec("ffprobe -f wav -of json=sv=replace:svr=abcdefgh -show_entries format_tags=title /input");
  assert.equal(closed, true);
  if (maxMemoryBytes === 1) {
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maxMemoryBytes/);
    assert.equal(result.stdout, "");
  } else {
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).format.tags.title, "abcdefghabcdefgh");
  }
});
