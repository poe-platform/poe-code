import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, createMemoryFuseFileSystem, mmdcCommands } from "../../src/core.js";

test("core Mermaid plugins snapshot options and retain array registration and PDF output", async () => {
  const settings = { limits: { maxSourceBytes: 4096 } };
  const plugin = mmdcCommands(settings);
  assert.equal(Array.isArray(plugin), true);
  assert.equal(plugin[0]?.name, "mmdc");
  assert.equal(Object.isFrozen(plugin), true);
  settings.limits.maxSourceBytes = 1;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/diagram.mmd", new TextEncoder().encode("graph LR; A-->B"));
  const shell = new Shell({ fs: fs }).use(plugin);
  try {
    const result = await shell.exec("mmdc -i /diagram.mmd -o /diagram.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, "/diagram.pdf")).subarray(0, 8)), "%PDF-1.7");
  } finally { await shell.dispose(); }
});

test("core Mermaid plugins validate limits before the first invocation", () => {
  assert.throws(() => mmdcCommands({ limits: { maxSourceBytes: -1 } }));
});
