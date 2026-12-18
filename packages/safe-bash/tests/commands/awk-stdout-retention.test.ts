import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk bounds stdout batches through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands({ maxBufferBytes: 64, maxRetainedBytes: 512 }));
  const records = ["x", "y", "z"].map(character => character.repeat(39) + "\n");
  const chunks: string[] = [];
  try {
    const result = await shell.exec(`awk 'BEGIN { ${records.map(record => `print "${record.trim()}"`).join("; ")} }'`, {
      stdout: { async write(chunk) { chunks.push(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, records.join(""));
    assert.deepEqual(chunks, records);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
