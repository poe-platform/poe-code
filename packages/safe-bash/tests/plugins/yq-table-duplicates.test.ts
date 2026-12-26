import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

for (const [format, input] of [["csv", "a,a\n1,2\n"], ["tsv", "a\ta\n1\t2\n"]] as const) {
  test(`bundled yq preserves duplicate ${format} headers through Shell and in-place conversion`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
    try {
      const result = await shell.exec(`yq -p=${format} -o=json -I=0 '.' -`, { stdin: input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '[{"a":1,"a":2}]\n', ""]);
      const filename = `/input.${format}`;
      await writeFuseFile(fs, filename, new TextEncoder().encode(input));
      const inplace = await shell.exec(`yq -p=${format} -o=json -I=0 -i '.[0] | keys' ${filename}`);
      assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, filename)), '["a","a"]\n');
    } finally { await shell.dispose(); }
  });
}
