import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

for (const [used, percent] of [[945755921747803, "21%"], [945755921747804, "22%"], [945755921747805, "22%"]] as const) {
  test(`bundled df preserves exact percentages for ${used} directly and in substitution`, async t => {
    const fs = createMemoryFuseFileSystem();
    const total = 4503599627370495;
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(printfCommands()).use(dfCommands({ mounts: [{
      source: "disk", target: "/", fstype: "fixture",
      totalBytes: total, usedBytes: used, availableBytes: total - used,
      totalInodes: total, usedInodes: used, availableInodes: total - used,
    }] }));
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    for (const script of ["df -B1 --output=pcent,ipcent /", 'printf "%s\\n" "$(df -B1 --output=pcent,ipcent /)"']) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `Use% IUse%\n ${percent}   ${percent}\n`);
      assert.equal(result.stderr, "");
    }
  });
}
