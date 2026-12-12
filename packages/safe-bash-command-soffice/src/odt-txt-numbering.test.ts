import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
async function convert(input: Uint8Array, route: "command" | "file" = "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.odt"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/output/input.txt")).split("\n").filter(line => line.length);
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) it(`exports the numbered fixture labels with four spaces of indentation (${route})`, async () => {
  assert.deepEqual(await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-numbered-list.odt", import.meta.url))), route), ["    1. Alpha item", "    2. Beta item"]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and previous TXT on numbering ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-numbered-list.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous TXT"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
  } finally { await fs.destroy(); }
});

for (const external of [false, true]) it(`exports starts, restarts and nested decimal levels from ${external ? "styles.xml" : "content.xml"}`, async () => {
  const styles = '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-prefix="(" style:num-suffix=")" text:start-value="3"/><text:list-level-style-number text:level="2" style:num-format="1" style:num-suffix="."/></text:list-style>';
  const body = '<text:p>Before</text:p><text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>Alpha</text:p><text:p>Extra</text:p><text:list><text:list-item><text:p>Nested</text:p></text:list-item><text:list-item><text:p>Next nested</text:p></text:list-item></text:list></text:list-item><text:list-item text:start-value="8"><text:p>Restart</text:p></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list><text:p>After</text:p>';
  const encoder = new TextEncoder();
  assert.deepEqual(await convert(createStoredZipArchive({
    "content.xml": encoder.encode(`<office:document-content ${ns}><office:automatic-styles>${external ? "" : styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(external ? {"styles.xml": encoder.encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)} : {})
  })), ["Before", "Header", "    (3) Alpha", "Extra", "        1. Nested", "        2. Next nested", "    (8) Restart", "    (9) Next", "After"]);
});
