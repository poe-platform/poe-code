import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { csvcut, csvcutCommands, evalSyncCsvcut } from "../../src/commands/csvcut/index.js";

test("bundled csvcut accepts empty stdin operands in shell and SDK calls", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(csvcutCommands());
  try {
    shell.register({ name: "sdk-cut", execute(context) { return csvcut(context, { filePath: "" }); } });
    const stdin = "a,b\nx,y\n";
    for (const command of ["csvcut", "csvcut -", "csvcut ''", "sdk-cut"]) {
      const result = await shell.exec(command, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdin);
      assert.equal(result.stderr, "");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("synchronous csvcut reads stdin for an empty operand without accessing files", () => {
  const stdin = "a,b\nx,y\n";
  assert.equal(evalSyncCsvcut(new TextEncoder().encode(stdin), [""], () => {
    assert.fail("empty stdin operand must not read a file");
  }), stdin);
});
