import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { statCommands } from "../../src/commands/stat/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published stat renders GNU reports and honors TZ and quoting through shell substitutions", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/report file", new TextEncoder().encode("hello"), { mode: 0o640 });
  const before = await statFusePath(memory, "/report file");
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    return { ...entry, attr: { ...entry.attr, mtimeNs: 0n } };
  } };
  const shell = new Shell({ fs }).use(statCommands());
  try {
    const report = await shell.exec("stat 'report file'");
    assert.equal(report.exitCode, 0, report.stderr);
    assert.equal(report.stderr, "");
    assert.ok(report.stdout.startsWith("  File: report file\n  Size: 5         \tBlocks: ?          IO Block: "));
    assert.ok(report.stdout.includes("Access: (0640/-rw-r-----)  Uid: (    0/    root)   Gid: (    0/    root)\n"));
    const command = "TZ=UTC-2 QUOTING_STYLE=c stat -c '%N|%y' 'report file'";
    for (const script of [command, `value=$(${command}); stat --printf="$value\\n" 'report file'`]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '"report file"|1970-01-01 02:00:00.000000000 +0200\n');
    }
    assert.deepEqual(await statFusePath(memory, "/report file"), before);
  } finally { await shell.dispose(); }
});
