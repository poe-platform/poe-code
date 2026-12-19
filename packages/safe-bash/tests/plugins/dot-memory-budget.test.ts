import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { dotCommands } from "safe-bash-command-dot";

for (const format of ["svg", "png"]) test(`bundled dot owns ${format} rendering memory`, async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/in.dot", new TextEncoder().encode("digraph { a -> b }"));
  await writeFuseFile(fs, "/out", original);
  const shell = new Shell({ fs }).use(dotCommands());
  const command = `dot -T${format} /in.dot -o /out`;
  try {
    await assert.rejects(shell.exec(command, { limits: { maxMemoryBytes: 0 } }), {
      limit: "maxMemoryBytes"
    });
    assert.deepEqual(await readFuseFile(fs, "/out"), original);
    const result = await shell.exec(`${command}; ${command}`, {
      limits: { maxMemoryBytes: 256 * 1024 * 1024 }
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, "/out");
    if (format === "svg") assert.match(new TextDecoder().decode(bytes), /<svg/);
    else assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  } finally { await shell.dispose(); }
});
