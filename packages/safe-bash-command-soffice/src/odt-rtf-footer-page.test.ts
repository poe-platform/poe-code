import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
  } finally {await fs.destroy();}
}
async function text(rtf: string) {
  let result = "";
  for await (const bytes of renderRtf(toByteSource(rtf), {format: "text", signal: new AbortController().signal})) result += new TextDecoder().decode(bytes);
  return result.trim();
}
for (const route of ["command", "file"] as const) {
  // LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reopens
  // this fixture's RTF with Page: 1 / Page: 2, and Page: 3 after adding a page.
  it(`exports the supplied footer as a live PAGE field (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-footer-page.odt", import.meta.url)));
    const rtf = await convert(input, route);
    assert.equal(rtf.split(String.raw`{\field{\*\fldinst PAGE}{\fldrslt 1}}`).length - 1, 1);
    assert.equal(rtf.split("{\\footer").length - 1, 1);
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.ok(!rtf.includes("99"), "discard the stale ODT field cache");
    assert.equal(await text(rtf), "First page\nSecond page", "footer stays outside the body story");
    assert.equal(await text(rtf.replace("{\\footer", "{")), "Page: 1\nFirst page\nSecond page");
  });
  it(`retains empty and nested footer PAGE fields alongside literal numbers (${route})`, async () => {
    const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY marker 99</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:master-styles><style:master-page style:name="Standard"><style:footer><text:p>Before <text:span><text:page-number text:select-page="current">99</text:page-number></text:span> between <text:page-number/> after 99</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
    });
    const rtf = await convert(input, route);
    assert.equal(rtf.split(String.raw`{\field{\*\fldinst PAGE}{\fldrslt 1}}`).length - 1, 2);
    assert.equal(await text(rtf), "BODY marker 99");
    assert.equal(await text(rtf.replace("{\\footer", "{")), "Before 1 between 1 after 99\nBODY marker 99");
  });
}
