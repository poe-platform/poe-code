import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/m4a-multiple-covers/expected.json" with { type: "json" };

// Recorded FFprobe 5.1.4 results; empty stream_groups and three-character
// packet flags follow FFmpeg 7.0.2. Each covr item contains two data children:
// J is a 270-byte 16x8 JPEG; P is a 95-byte 12x6 PNG.
for (const fixture of fixtures) {
  test(`bundled ffprobe preserves both ${fixture.name} M4A pictures in source order`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const bytes = readFileSync(new URL(`./fixtures/m4a-multiple-covers/${fixture.name}.m4a`, import.meta.url));
    await writeFuseFile(fs, "/in.m4a", bytes);
    for (const entry of fixture.cases) {
      const result = await shell.exec(`ffprobe ${entry.args.join(" ")}`);
      assert.equal(result.exitCode, 0, `${entry.name}: ${result.stderr}`);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), entry.expected, entry.name);
    }
  });
}

test("bundled ffprobe preserves AAC and excludes artwork from uppercase V", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.m4a", readFileSync(new URL("./fixtures/m4a-multiple-covers/JP.m4a", import.meta.url)));
  await writeFuseFile(fs, "/audio.m4a", readFileSync(new URL("./fixtures/aac-packet-timing/aac-copy.m4a", import.meta.url)));
  for (const input of ["/in.m4a", "/audio.m4a"]) {
    const audio = await shell.exec(`ffprobe -select_streams a -show_entries stream=index,codec_name -of json ${input}`);
    assert.equal(audio.exitCode, 0, audio.stderr);
    assert.deepEqual(JSON.parse(audio.stdout).streams, [{ index: 0, codec_name: "aac" }]);
    for (const selection of input === "/in.m4a" ? ["V"] : ["v", "v:1", "V"]) {
      const result = await shell.exec(`ffprobe -select_streams ${selection} -show_streams -show_packets -of json ${input}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { packets: [], streams: [] });
    }
  }
});
