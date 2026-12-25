import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";
import { gzipCommands } from "../../src/commands/gzip/index.js";

// Recorded gzip bytes for "hello\n"; no native reference process runs in CI.
const compressed = Uint8Array.from(Buffer.from("1f8b0800000000000203cb48cdc9c9e7020020303a3606000000", "hex"));

test("published rg decodes virtual files, compressed content and preprocessor output", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(Buffer.from("\ufeffhello\n", "utf16le"));
  await writeFuseFile(fs, "/utf16", input);
  await writeFuseFile(fs, "/log.gz", compressed);
  await writeFuseFile(fs, "/crlf", new TextEncoder().encode("hit\r"));
  await writeFuseFile(fs, "/bom", new TextEncoder().encode("\ufeff\ufeffhello\n"));
  const shell = new Shell({ fs }).use(rgCommands()).use(gzipCommands());
  const preprocessed: string[][] = [];
  shell.commands.register({ name: "extract", async execute(context) {
    preprocessed.push([...context.args]);
    await context.stdout.write(new TextEncoder().encode("converted\n"));
    return { exitCode: 0 };
  } });
  try {
    for (const [script, stdout] of [
      ["rg -n hello utf16", "1:hello\n"],
      ["rg -n -Eutf-8 hello bom", "1:\ufeffhello\n"],
      ["rg -z hello log.gz", "hello\n"],
      ["rg --crlf -n hit crlf", "1:hit\r\r\n"],
      ["rg --pre extract converted utf16", "converted\n"],
    ]) {
      const result = await shell.exec(script!);
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout, stderr: "" });
    }
    assert.deepEqual(preprocessed, [["/utf16"]]);
    assert.deepEqual(await readFuseFile(fs, "/utf16"), input);
    assert.deepEqual(await readFuseFile(fs, "/log.gz"), compressed);
  } finally { await shell.dispose(); }
});
