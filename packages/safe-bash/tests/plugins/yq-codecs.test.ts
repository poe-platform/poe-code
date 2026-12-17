import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

for (const [format, input] of [
  ["hcl", 'name = "demo"\nports = [80, 443]'],
  ["kyaml", '{name: "demo", ports: [80, 443,],}'],
  ["lua", 'return {name = "demo", ports = {80, 443}}'],
] as const) test(`bundled yq decodes ${format} through the shell plugin`, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(yqCommands());
  try {
    const result = await shell.exec(`yq -p=${format} -o=json -I=0 .`, { stdin: input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '{"name":"demo","ports":[80,443]}\n', ""]);
  } finally { await shell.dispose(); }
});
