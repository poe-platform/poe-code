import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded upstream FFprobe results: Matroska attachments have no seek index.
// Explicit starts fail even at zero; intervals without a start need no seek.
test("bundled ffprobe propagates attachment-only Matroska seek failures", async () => {
  const bytes = readFileSync(new URL("./fixtures/ffprobe-matroska/attachments.mkv", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffprobeCommands({ limits: {
    maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 10000
  } }));
  try {
    await writeFuseFile(fs, "/tracks.mkv", bytes);
    for (const [interval, fails] of [
      ["0%+#3", true], ["0.25%+#3", true], ["0%+#1,0%+#1", true],
      ["%+#3", false], ["%+0.128", false]
    ] as const) {
      const result = await shell.exec(`ffprobe -v error -select_streams t -read_intervals '${interval}' -show_error -count_packets -show_entries packet=stream_index,pts:packet_side_data=:stream=index,nb_read_packets -of json /tracks.mkv`);
      assert.equal(result.exitCode, fails ? 1 : 0, `${interval}: ${result.stderr}`);
      const output = JSON.parse(result.stdout);
      assert.deepEqual(output.packets, [], interval);
      if (fails) {
        assert.equal(output.error.code, -1, interval);
        assert.equal(output.streams, undefined, interval);
        assert.notEqual(result.stderr, "", interval);
      } else {
        assert.equal(output.error, undefined, interval);
        assert.deepEqual(output.streams, [{ index: 3 }], interval);
        assert.equal(result.stderr, "", interval);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
