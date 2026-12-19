import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 results; GIF selections also confirmed with WASM 5.1.4.
const cases = [
  {
    name: "GIF without comments", path: "/in.gif",
    hex: "47494638396104000400f00000ff000000000021ff0b4e45545343415045322e30030100000021f904000a0000002c0000000004000400000204848f09050021f904005a0000002c0000000004000400800080000000000204848f09050021f904000a0000002c0000000004000400800000ff0000000204848f0905003b",
    entries: ["format_tags", "format_tags=comment"], expected: { format: {} }
  },
  {
    name: "WAV with a filtered-out title", path: "/in.wav",
    hex: "524946464e00000057415645666d74201000000001000100401f0000803e0000020010004c49535412000000494e464f494e414d060000005469746c6500646174611000000000000000000000000000000000000000",
    entries: ["format_tags=missing"], expected: { format: { tags: {} } }
  }
];

for (const fixture of cases) for (const pipe of [false, true]) {
  test(`bundled ffprobe preserves empty sections for ${fixture.name} via ${pipe ? "stdin" : "file"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    const bytes = Buffer.from(fixture.hex, "hex");
    try {
      if (!pipe) await writeFuseFile(fs, fixture.path, bytes);
      for (const entries of fixture.entries) {
        const result = await shell.exec(`ffprobe -v error -show_entries ${entries} -of json ${pipe ? "pipe:0" : fixture.path}`,
          pipe ? { stdin: bytes } : {});
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), fixture.expected);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
