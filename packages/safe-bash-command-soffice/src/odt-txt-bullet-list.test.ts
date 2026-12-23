import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
function document(body: string, named = false) {
  const levels = [1, 2, 3, 4].map(level => `<text:list-level-style-bullet text:level="${level}" text:bullet-char="★"/>`).join("");
  const styles = `<text:list-style style:name="L">${levels}</text:list-style>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${named ? "" : styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named ? styles : ""}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file", filter = "txt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", filter, "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    // Encoding and blank-line parity are separate; keep every space within a paragraph.
    return new TextDecoder().decode(await readFuseFile(fs, "/input.txt")).split("\n").filter(line => line.length);
  } finally { await fs.destroy(); }
}
{
  it(`retains both supplied ODT bullet labels in TXT (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-bullet-list.odt", import.meta.url)));
    assert.deepEqual(await convert(input, "command"), ["    • Alpha item", "    • Beta item"]);
  });
  for (const filter of ["txt", "txt:Text (encoded):UTF8"]) for (const named of [false, true]) it(`exports nested and suppressed bullets without leaking labels (command, named=${named}, ${filter})`, async () => {
    const input = document('<text:p>Before</text:p><text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>Outer</text:p><text:p>Continued</text:p><text:list><text:list-item><text:p>Inner</text:p><text:list><text:list-item><text:p>Third</text:p><text:list><text:list-item><text:p>Fourth</text:p></text:list-item></text:list></text:list-item></text:list></text:list-item></text:list><text:p>Resumed</text:p></text:list-item><text:list-item><text:p/></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list><text:p>After</text:p>', named);
    // Actual @matbee/libreoffice-converter 2.7.2 WASM: authored ★ is normalized
    // by level, headers/continuations have no label, and indentation is 4 spaces/level.
    assert.deepEqual(await convert(input, "command", filter), ["Before", "      Header", "    • Outer", "      Continued", "        ◦ Inner", "            ▪ Third", "                • Fourth", "      Resumed", "    • ", "    • Next", "After"]);
  });
}
for (const mode of ["cancel", "output-limit", "input-limit"] as const) it(`preserves source and previous TXT on ${mode}`, async () => {
  const input = document('<text:list text:style-name="L"><text:list-item><text:p>Item</text:p></text:list-item></text:list>');
  const previous = encode("previous TXT"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 1} : mode === "input-limit" ? {maxInputBytes: 1} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.txt"]);
  } finally { await fs.destroy(); }
});
