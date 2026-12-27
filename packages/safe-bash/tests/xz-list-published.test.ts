import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { xzCommands } from "../src/commands/xz/index.js";

test("bundled XZ verbose listings retain failed operands and original positions", async () => {
  const fs = createMemoryFuseFileSystem();
  const errors: unknown[] = [];
  const shell = new Shell({ fs, cwd: "/", onInternalError(error) { errors.push(error); } }).use(xzCommands());
  try {
    await writeFuseFile(fs, "/good.xz", Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAAAAARZWg==", "base64"));
    for (const flag of ["-lv", "-lvv"]) {
      const result = await shell.exec(`xz ${flag} missing.xz good.xz`);
      assert.deepEqual(errors, []);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "xz: missing.xz: No such file or directory\n");
      assert.ok(result.stdout.startsWith("missing.xz (1/2)\n\ngood.xz (2/2)\n  Streams:           1\n"), result.stdout);
      assert.ok(!result.stdout.includes("Totals:"));
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
