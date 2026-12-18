import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv admits its output copy within the configured buffer cap", async t => {
  const args = ["-f", "UTF-8", "-t", "UTF-8"];
  const input = "A".repeat(512);
  const liveBytes = args.length * 64 + 128 + args.reduce((sum, arg) => sum + arg.length * 8, 0)
    + 256 + input.length + 32_768 + 256;
  for (const copyRoom of [0, input.length]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(iconvCommands({
      limits: { maxBufferedBytes: liveBytes + copyRoom },
    }));
    t.after(() => shell.dispose());
    const result = await shell.exec(`iconv ${args.join(" ")}`, { stdin: input });
    assert.equal(result.exitCode, copyRoom ? 0 : 1);
    assert.equal(result.stdout, copyRoom ? input : "");
    assert.equal(result.stderr, copyRoom ? "" : "iconv: buffered bytes limit exceeded\n");
  }
});
