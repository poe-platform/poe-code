import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled docx preserves failure status when JSON cannot fit", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { docxCommands } from "./src/commands/docx/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  const shell = new api.Shell({ fs }).use(api.docxCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const usage = await shell.exec("docx inspect /input.docx --json --limit serializedOutput=64 --limit diagnosticBytes=1 --bad");
  assert.equal(usage.exitCode, 2);
  assert.equal(usage.stdout, "");
  assert.equal(Buffer.byteLength(usage.stderr), 1);
  const discovery = await shell.exec("docx inspect --help --json --limit serializedOutput=1 --limit diagnosticBytes=64");
  assert.equal(discovery.exitCode, 4);
  assert.equal(discovery.stdout, "");
  assert.ok(Buffer.byteLength(discovery.stderr) <= 64);
  const admitted = await shell.exec("docx inspect /input.docx --json --limit serializedOutput=1024 --bad");
  assert.equal(admitted.exitCode, 2);
  assert.equal(JSON.parse(admitted.stdout).errors[0].code, "usage");
});
