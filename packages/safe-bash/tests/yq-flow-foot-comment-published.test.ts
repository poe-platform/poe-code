import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

// Recorded with Mike yq 4.53.3 and 4.54.3; exercise the pinned command via Shell.
for (const root of ["{a: one, b: two}", "[one, two]", "{}", "[]"]) {
  test(`bundled yq keeps flow footers separate on ${root}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
    try {
      for (const inline of ["", " # inline"]) {
        await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(`${root}${inline}\n`));
        const result = await shell.exec('yq \'. foot_comment = "footer"\' input.yaml');
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          [0, `${root}${inline}\n# footer\n`, ""]);
        await writeFuseFile(fs, "/output.yaml", new TextEncoder().encode(result.stdout));
        const metadata = await shell.exec("yq -o=json -I=0 '[foot_comment,line_comment]' output.yaml");
        assert.deepEqual([metadata.exitCode, metadata.stdout, metadata.stderr],
          [0, `${JSON.stringify(["footer", inline ? "inline" : ""])}\n`, ""]);
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
