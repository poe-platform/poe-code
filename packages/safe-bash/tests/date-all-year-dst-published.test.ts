import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { dateCommands } from "../src/commands/date/index.js";
import { Shell } from "../src/shell/index.js";

const instants = [1704067200, 1718452800, 1735687800];
const input = instants.map(instant => `@${instant}\n`).join("");
const format = "'+%F %T|%z|%Z'";

for (const [timezone, expected] of [
  ["AAA0BBB,J1/0,J365/25", [
    "2024-01-01 01:00:00|+0100|BBB",
    "2024-06-15 13:00:00|+0100|BBB",
    "2025-01-01 00:30:00|+0100|BBB",
  ]],
  ["AAA0BBB-0:30,J1/0,J365/24:30", [
    "2024-01-01 00:30:00|+0030|BBB",
    "2024-06-15 12:30:00|+0030|BBB",
    "2025-01-01 00:00:00|+0030|BBB",
  ]],
  ["AAA0BBB,J1/0,J365/24", [
    "2024-01-01 01:00:00|+0100|BBB",
    "2024-06-15 13:00:00|+0100|BBB",
    "2024-12-31 23:30:00|+0000|AAA",
  ]],
  ["UTC0", [
    "2024-01-01 00:00:00|+0000|UTC",
    "2024-06-15 12:00:00|+0000|UTC",
    "2024-12-31 23:30:00|+0000|UTC",
  ]],
] as const) {
  for (const route of ["argument", "file", "stdin"] as const) {
    test(`bundled date preserves ${timezone} through ${route}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(dateCommands());
      const bytes = new TextEncoder().encode(input);
      try {
        await writeFuseFile(fs, "/dates", bytes);
        const script = route === "argument"
          ? instants.map(instant => `date --date @${instant} ${format}`).join("; ")
          : `date --file ${route === "file" ? "/dates" : "-"} ${format}`;
        const result = await shell.exec(script, {
          env: { LC_ALL: "C", TZ: timezone },
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += 3) {
              yield bytes.slice(offset, offset + 3);
            }
          } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
          exitCode: 0, stdout: expected.join("\n") + "\n", stderr: "",
        });
        assert.deepEqual(await readFuseFile(fs, "/dates"), bytes);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
