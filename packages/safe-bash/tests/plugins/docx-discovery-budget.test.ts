import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled docx admits discovery strings and bytes against retained memory", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { docxCommands } from "./src/commands/docx/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  const shell = new api.Shell({ fs }).use(api.docxCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });

  const rejected = await shell.exec("docx capabilities --json --limit retainedBytes=400000");
  assert.equal(rejected.exitCode, 4, rejected.stderr);
  assert.equal(JSON.parse(rejected.stdout).errors[0].code, "limit-exceeded");

  const admitted = await shell.exec("docx capabilities --json --limit retainedBytes=4000000");
  assert.equal(admitted.exitCode, 0, admitted.stderr);
  assert.equal(JSON.parse(admitted.stdout).data.input, null);
  assert.equal(admitted.stderr, "");
});
