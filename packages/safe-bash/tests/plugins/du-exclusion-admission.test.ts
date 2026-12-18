import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { duCommands } from "../../src/commands/du/index.js";

test("bundled du stops exclusion reads at the remaining metadata budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/patterns", new TextEncoder().encode("abc\n".repeat(32)));
  let read = 0;
  const observed = new Proxy(fs, { get(target, property) {
    if (property === "read") return async (...args: Parameters<typeof fs.read>) => {
      const bytes = await fs.read(...args); read += bytes.length; return bytes;
    };
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs: observed, cwd: "/" }).use(duCommands({
    limits: { maxArgumentBytes: 1000, maxMetadataBytes: 25, maxPathBytes: 100 },
  }));
  try {
    const result = await shell.exec("du -bcXpatterns tree");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /metadata limit/u);
    assert.ok(read > 0 && read <= 26, `read ${read} bytes`);
  } finally { await shell.dispose(); }
});
