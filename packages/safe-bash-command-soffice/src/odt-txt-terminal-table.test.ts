import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM outputs from @matbee/libreoffice-converter 2.7.2.
const cases = [
  ["one-row", "A\tB\n\n"],
  ["two-rows", "A\tB\nC\tD\n\n"],
  ["followed", "A\tB\nAfter\n"]
];
for (const route of ["command", "file"] as const) for (const [name, expected] of cases) {
  it(`preserves TXT terminal table paragraph: ${name} (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-txt-table-${name}.odt`, import.meta.url)));
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.odt"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output/input.txt")), expected);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    } finally { await fs.destroy(); }
  });
}
