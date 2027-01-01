import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

for (const sizes of [[Number.MAX_SAFE_INTEGER, 2], [2, Number.MAX_SAFE_INTEGER], [10, 2]]) {
  for (const occupancy of ["empty", "full", "unknown"] as const) {
    test(`bundled df totals: ${sizes.join(" + ")}, ${occupancy}`, async t => {
      const fs = createMemoryFuseFileSystem();
      const mounts = Object.freeze(sizes.map((size, i) => Object.freeze({
        source: `disk${i}`, target: `/m${i}`, fstype: "fixture",
        totalBytes: size, usedBytes: occupancy === "unknown" ? null : occupancy === "full" ? size : 0,
        availableBytes: occupancy === "full" ? 0 : size,
        totalInodes: size, usedInodes: occupancy === "unknown" ? null : occupancy === "full" ? size : 0,
        availableInodes: occupancy === "full" ? 0 : size,
      })));
      const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(printfCommands()).use(dfCommands({ mounts }));
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      const total = sizes.reduce((sum, size) => sum + BigInt(size), 0n).toString();
      const counts = (size: string, unknown: boolean) => [size, unknown ? "-" : occupancy === "full" ? size : "0", occupancy === "full" ? "0" : size];
      const script = "df -B1 --output=source,size,used,avail,itotal,iused,iavail --total";
      for (const command of [script, `printf '%s\\n' "$(${script})"`]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdout.trim().split("\n").slice(1).map(line => line.trim().split(/\s+/)), [
          ...sizes.map((size, i) => [`disk${i}`, ...counts(String(size), occupancy === "unknown"), ...counts(String(size), occupancy === "unknown")]),
          ["total", ...counts(total, false), ...counts(total, false)],
        ]);
      }
    });
  }
}
