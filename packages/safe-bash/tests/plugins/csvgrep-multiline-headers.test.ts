import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";
import { Shell } from "../../src/shell/index.js";

// Recorded csvkit 2.2.0 output; physical line numbers precede filtering.
for (const [input, output] of [
  ["x,z\na,b\n", "line_numbers,x,z\n1,a,b\n"],
  ['"x\ny",z\na,b\n', '1,"x\ny",z\n2,a,b\n'],
  ['\ufeff"x\ny\nz",z\nb,b\na,b\n', '2,"x\ny\nz",z\n4,a,b\n'],
] as const) test(`sync csvgrep numbers the header: ${JSON.stringify(input)}`, () => {
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-l", "-c1", "-ma"]), output);
});

test("published csvgrep numbers multiline headers with BOM and zero-based selection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(csvgrepCommands());
  try {
    const result = await shell.exec("csvgrep -l --zero -c0 -ma --add-bom", {
      stdin: '\ufeff"x\ny",z\na,b\n',
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '\ufeff1,"x\ny",z\n2,a,b\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
