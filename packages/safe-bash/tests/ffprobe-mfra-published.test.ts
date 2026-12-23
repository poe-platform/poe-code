import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe selects MFRA clocks and falls back when the trailer is absent", async () => {
  // Recorded FFprobe 7.0.2 output: 12 H.264 B-frames at 4 fps, 16x16 pixels.
  // Packet hashes verify that clock selection preserves payloads and decode order.
  const reference = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffprobe-mfra.json.gz", import.meta.url))).toString()) as {
    fixtures: Record<string, string>;
    cases: { name: string; fixture: string; args: string[]; expected: unknown }[];
  };
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    for (const row of reference.cases) {
      await writeFuseFile(fs, "/in.mp4", Buffer.from(reference.fixtures[row.fixture]!, "hex"));
      const result = await shell.exec(["ffprobe", ...row.args].join(" "));
      assert.equal(result.exitCode, 0, `${row.name}: ${result.stderr}`);
      assert.equal(result.stderr, "", row.name);
      assert.deepEqual(JSON.parse(result.stdout), row.expected, row.name);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
