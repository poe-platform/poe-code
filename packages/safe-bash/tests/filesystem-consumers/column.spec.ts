import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PluginHost } from "safe-bash-contracts";
import { createColumnCommand } from "safe-bash-command-column";

test("shell pipeline preserves the column success status for legacy-encoded input", async () => {
  const shellSource: string = "../../src/shell/shell.js";
  const pluginsSource: string = "../../src/plugins/index.js";
  const { Shell } = await import(shellSource);
  const { agentCommands } = await import(pluginsSource);
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/work" }).use(agentCommands());
  shell.use({ name: "source-column", setup(host: PluginHost) {
    host.commands.register(createColumnCommand(), { replace: true });
  } });
  try {
    const result = await shell.exec(String.raw`printf 'caf\351 1\nx 22\n' | column -t; echo "rc=$?"`);
    assert.equal(result.stdout, "caf\\xe9  1\nx        22\nrc=0\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});
