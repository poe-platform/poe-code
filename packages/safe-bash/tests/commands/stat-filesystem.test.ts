import assert from "node:assert/strict";
import test from "node:test";
import { statCommands } from "../../src/commands/stat/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published stat reports filesystem metadata directly and inside substitutions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(statCommands({ statfs: () => ({
    bavail: 700n, blocks: 1000n, files: 100n, ffree: 80n, bfree: 800n,
    fsid: 0x1234abcdefn, namelen: 255n, bsize: 4096n, frsize: 1024n, type: 0xef53n, typeName: "ext2/ext3",
  }) }));
  try {
    const direct = await shell.exec("stat -f -c '%b %f %a %c %d %T' /");
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.equal(direct.stdout, "1000 800 700 100 80 ext2/ext3\n");
    assert.equal(direct.stderr, "");
    const substitution = await shell.exec('value=$(stat -ft /); stat -f --printf="$value\\n" /');
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stdout, "/ 1234abcdef 255 ef53 4096 1024 1000 800 700 100 80\n");
    assert.equal(substitution.stderr, "");
  } finally { await shell.dispose(); }
});
