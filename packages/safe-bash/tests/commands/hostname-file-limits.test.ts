import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname bounds identity reads before buffering", async () => {
  for (const fileSource of [false, true]) {
    for (const maxFileBytes of [2, 3]) {
      const memory = createMemoryFuseFileSystem();
      await mkdirFusePath(memory, "/etc");
      await writeFuseFile(memory, fileSource ? "/name" : "/etc/hostname", new TextEncoder().encode("abc"));
      let reads = 0;
      const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
        reads++;
        return memory.read(...args);
      } };
      const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true, limits: { maxFileBytes } }));
      try {
        const result = await shell.exec(fileSource ? "hostname -F /name" : "hostname");
        assert.equal(result.exitCode, maxFileBytes === 2 ? 1 : 0);
        assert.equal(result.stderr, maxFileBytes === 2 ? "hostname: hostname file exceeds size limit\n" : "");
        assert.equal(result.stdout, maxFileBytes === 3 && !fileSource ? "abc\n" : "");
        if (maxFileBytes === 2) assert.equal(reads, 0);
        else assert.ok(reads > 0);
      } finally {
        await shell.dispose();
      }
    }
  }
});
