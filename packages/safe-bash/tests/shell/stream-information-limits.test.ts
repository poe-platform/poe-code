import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nlCommands } from "../../src/commands/nl/index.js";
import { tacCommands } from "../../src/commands/tac/index.js";

for (const [name, plugin, family] of [
  ["nl", nlCommands, "stream-format"],
  ["tac", tacCommands, "stream-inspection"],
] as const) {
  test(`bundled ${name} admits information through command byte budgets`, async t => {
    for (const [limits, label] of [
      [{ maxArgumentBytes: 1 }, "argument"],
      [{ maxOutputBytes: 1 }, "output"],
    ] as const) {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(plugin({ limits }));
      t.after(() => shell.dispose());
      const result = await shell.exec(`${name} --help`, {
        stdin: { [Symbol.asyncIterator]() { return { async next() { throw new Error("information must not read stdin"); } }; } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `${name}: EFBIG: ${family} ${label} limit exceeded\n`);
    }
    const expected = `${name} (safe-bash virtual implementation)\n`;
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(plugin({
      limits: { maxArgumentBytes: 9, maxOutputBytes: new TextEncoder().encode(expected).length },
    }));
    t.after(() => shell.dispose());
    const result = await shell.exec(`${name} --version`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}
