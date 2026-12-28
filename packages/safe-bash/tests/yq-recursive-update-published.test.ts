import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq recursively renames nested keys through Shell and in place", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = "items:\n  - {name: one, settings: {port: 80}}\n";
  const expected = "P_items:\n  - {P_name: one, P_settings: {P_port: 80}}\n";
  const expression = '(.. | select(tag == "!!map")) |= with_entries(.key |= "P_" + .)';
  try {
    await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(input));
    const output = await shell.exec(`yq '${expression}' input.yaml`);
    assert.deepEqual([output.exitCode, output.stdout, output.stderr], [0, expected, ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), input);
    const saved = await shell.exec(`yq -i '${expression}' input.yaml`);
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), expected);
  } finally { await shell.dispose(); await fs.destroy(); }
});
