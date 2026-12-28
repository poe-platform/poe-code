import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { nlCommands } from "../src/commands/nl/index.js";

for (const [options, expected] of [
  ["-d '' -d X", "1|a\n2|X\n3|XX\n4|XXX\n5|XY\n6|XYXY\n7|XYXYXY\n8|b\n"],
  ["-d abc --section-delimiter= -dX --section-delimiter XY", "1|a\n2|X\n3|XX\n4|XXX\n5|XY\n6|XYXY\n7|XYXYXY\n8|b\n"],
  ["-d '' -d X -d XXX", "1|a\n2|X\n3|XX\n\n  XY\n  XYXY\n  XYXYXY\n  b\n"],
] as const) {
  for (const chunkSize of [1, 7]) {
    test(`bundled nl preserves empty delimiter history: ${options}, ${chunkSize}-byte chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(nlCommands());
      const input = Buffer.from("a\nX\nXX\nXXX\nXY\nXYXY\nXYXYXY\nb\n");
      async function* stdin() {
        const chunk = new Uint8Array(chunkSize);
        for (let offset = 0; offset < input.length; offset += chunkSize) {
          const bytes = input.subarray(offset, offset + chunkSize);
          chunk.set(bytes);
          yield chunk.subarray(0, bytes.length);
          chunk.fill(0xff);
        }
      }
      try {
        const result = await shell.exec(`nl -w1 -s'|' ${options}`, { stdin: stdin() });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
      } finally { await shell.dispose(); await fs.destroy(); }
    });
  }
}
