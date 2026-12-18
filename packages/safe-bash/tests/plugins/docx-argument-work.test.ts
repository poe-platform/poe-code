import assert from "node:assert/strict";
import test from "node:test";
import { createDocxInspectionCommandEngine } from "safe-bash-command-docx/sdk";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { docxCommands } from "../../src/commands/docx/index.js";

test("bundled docx rejects argument work above the host budget before input acquisition", async context => {
  const fs = createMemoryFuseFileSystem();
  const engine = createDocxInspectionCommandEngine({ documentLimits: { work: 1 } });
  const shell = new Shell({ fs }).use(docxCommands({ engine }));
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("docx " + Array.from({ length: 32 }, () => "x").join(" "));
  assert.equal(result.exitCode, 4, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /work limit exceeded/);
});
