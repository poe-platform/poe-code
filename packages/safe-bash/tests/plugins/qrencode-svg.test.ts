import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { optionalCommands } from "../../src/lazy-optional.js";

test("bundled qrencode writes inline compact SVG through a shell pipeline", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(standardCommands())
    .use(optionalCommands({ commands: ["qrencode"] }));
  try {
    const result = await shell.exec(
      "printf '12345' | qrencode -t SVG --micro -s 2 -m 1 --inline --rle --svg-path -o /qr.svg && cat /qr.svg"
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    // Recorded qrencode 4.1.1 output, also checked in the command's renderer suite.
    assert.equal(createHash("sha256").update(result.stdout).digest("hex"),
      "79cbd3ef78d1cf82ddab0e6cc9f5c4e7d2ff42334f30c874f7d366db9074aa31");
    const physical = await shell.exec(
      "printf '12345' | qrencode -t SVG --micro -s 6 -m 2 -d 72 --inline --rle --svg-path -o /qr.svg && cat /qr.svg"
    );
    assert.equal(physical.exitCode, 0, physical.stderr);
    assert.equal(physical.stderr, "");
    assert.ok(physical.stdout.includes('<svg width="3.17cm" height="3.17cm" viewBox="0 0 15 15"'));
  } finally {
    await shell.dispose();
  }
});
