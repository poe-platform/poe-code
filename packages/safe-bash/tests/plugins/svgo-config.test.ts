import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { svgoCommands } from "../../src/commands/svgo/index.js";

test("svgo loads virtual config through its command adapter and preserves redirected output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(svgoCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode('export default {plugins: [{name: "removeAttrs", params: {attrs: "width"}}]};'));
  const source = '<svg><rect width="10" height="20"/></svg>';
  const result = await shell.exec("svgo --config=svgo.config.mjs > /optimized.svg", { stdin: source });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/optimized.svg")), '<svg><rect height="20"/></svg>');
  const plugins = await shell.exec("svgo --show-plugins");
  assert.equal(plugins.exitCode, 0, plugins.stderr);
  assert.ok(plugins.stdout.includes("[ removeAttrs ]"));
});
