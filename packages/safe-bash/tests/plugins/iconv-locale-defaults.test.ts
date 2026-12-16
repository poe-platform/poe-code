import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv uses locale codesets and German transliteration through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(iconvCommands());
  const input = Uint8Array.of(0x63, 0x61, 0x66, 0xe9);
  try {
    await writeFuseFile(fs, "/input", input);
    const converted = await shell.exec("LC_ALL=en_US.ISO-8859-1 iconv -t UTF-8 /input");
    assert.deepEqual({ exitCode: converted.exitCode, stdout: converted.stdout, stderr: converted.stderr }, {
      exitCode: 0, stdout: "café", stderr: "",
    });
    const transliterated = await shell.exec("LC_ALL=de_DE.ISO-8859-1 iconv -f UTF-8 -t ASCII//TRANSLIT -o /output", { stdin: "café üß" });
    assert.deepEqual({ exitCode: transliterated.exitCode, stdout: transliterated.stdout, stderr: transliterated.stderr }, {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "cafe uess");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
