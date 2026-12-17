import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { optionalCommands } from "../../src/lazy-optional.js";

test("bundled qrencode separates verbose diagnostics from images and reports encoding failures", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(optionalCommands({ commands: ["qrencode"] }));
  try {
    const result = await shell.exec("qrencode --verb --ty=SVG --out=/qr.svg hello 2>/diagnostics");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/diagnostics")), "File: /qr.svg, Version: 1\n");
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/qr.svg")).includes("<svg"));

    const failed = await shell.exec(`qrencode --verbose -t SVG -o /failed.svg -8 -v 1 --strict-version '${"x".repeat(30)}'`);
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
    assert.equal(failed.stderr, "Failed to encode the input data: Input data too large\n");
    await assert.rejects(readFuseFile(fs, "/failed.svg"), { code: "ENOENT" });
  } finally {
    await shell.dispose();
  }
});
