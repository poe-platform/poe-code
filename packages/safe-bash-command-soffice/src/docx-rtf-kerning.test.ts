import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxMetadata, docxDocumentPrefix, docxDocumentSuffix } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/><w:color w:val="123456"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const style = (id: string, kern?: number, base = "", type = "paragraph", fallback = false) =>
  `<w:style w:type="${type}" w:styleId="${id}"${fallback ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}</w:rPr></w:style>`;
const document = (body: string, styles = "") => createStoredZipArchive(Object.fromEntries(Object.entries({
  ...docxMetadata,
  "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix,
  "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`
}).map(([name, text]) => [name, encode(text)])));
const defaults = '<w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="96"/></w:rPr></w:rPrDefault></w:docDefaults>';

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  return new TextDecoder().decode(await readFuseFile(fs, "/output/input.rtf"));
}

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// exports automatic kerning as a boolean, even for a threshold above the font size.
it(`retains the supplied kerning controls (command)`, async () => {
  const results: string[] = [];
  for (const [name, enabled] of [["omitted", 0], ["off", 0], ["on", 1], ["high-threshold", 1]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtf-kerning/docx-rtf-kerning-${name}.docx`, import.meta.url)));
    const rtf = await convert(input, "command");
    assert.match(rtf, new RegExp(`\\\\kerning${enabled}[^{}]* AVATAR To WA Yo}`));
    assert.ok(rtf.includes("Arial;") && rtf.includes("\\fs48"));
    results.push(rtf);
  }
  assert.equal(results[0], results[1]);
  assert.equal(results[2], results[3]);
  assert.notEqual(results[0], results[2]);
});

for (const [label, definitions, paragraph, properties, surrounding, target] of [
  ["omitted", "", "", "", 1, 1],
  ["empty run defaults", '<w:docDefaults><w:rPrDefault/></w:docDefaults>', "", "", 0, 0],
  ["document defaults", defaults, "", "", 1, 1],
  ["default paragraph", style("Normal", 96, "", "paragraph", true), "", "", 1, 1],
  ["paragraph basedOn", style("Base", 96) + style("Child", undefined, "Base"), "Child", "", 1, 1],
  ["nearest paragraph off", style("Base", 96) + style("Child", 0, "Base"), "Child", "", 0, 0],
  ["character basedOn", style("Base", 0, "", "character") + style("Child", undefined, "Base", "character"), "", '<w:rStyle w:val="Child"/>', 1, 0],
  ["character off", defaults + style("Base", 96, "", "character") + style("Child", 0, "Base", "character"), "", '<w:rStyle w:val="Child"/>', 1, 0],
  ["direct off", defaults + style("Character", 96, "", "character"), "", '<w:rStyle w:val="Character"/><w:kern w:val="0"/>', 1, 0],
  ["direct off with implicit default", "", "", '<w:kern w:val="0"/>', 1, 0],
  ["direct on", '<w:docDefaults><w:rPrDefault/></w:docDefaults>', "", '<w:kern w:val="24"/>', 0, 1],
  ["unrelated character style", defaults + style("Character", undefined, "", "character"), "", '<w:rStyle w:val="Character"/>', 1, 1]
] as const) it(`retains ${label} without leaking between RTF runs or table cells`, async () => {
  const paragraphXml = `<w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr>${run("Before")}${run("Target", properties)}${run("After")}</w:p>`;
  const rtf = await convert(document(paragraphXml + `<w:tbl><w:tblGrid><w:gridCol w:w="8640"/></w:tblGrid><w:tr><w:tc>${paragraphXml}</w:tc></w:tr></w:tbl>`, definitions));
  for (const [text, enabled] of [["Before", surrounding], ["Target", target], ["After", surrounding]]) {
    const groups = [...rtf.matchAll(new RegExp(`\\{([^{}]*) ${text}\\}`, "g"))];
    assert.equal(groups.length, 2);
    for (const [, controls] of groups) {
      assert.ok(controls!.includes(`\\kerning${enabled}`), `${text}: ${controls}`);
      assert.ok(controls!.includes("\\f1") && controls!.includes("\\fs48") && controls!.includes("\\cf1"));
    }
  }
  assert.ok(rtf.includes("\\red18\\green52\\blue86;"));
});

it("retains kerning when it is the only authored run property", async () => {
  const rtf = await convert(document('<w:p><w:r><w:rPr><w:kern w:val="96"/></w:rPr><w:t>Enabled</w:t></w:r><w:r><w:t>Reset</w:t></w:r></w:p>'));
  assert.match(rtf, /\\kerning1[^{}]* Enabled}/);
  assert.match(rtf, /\\kerning1[^{}]* Reset}/);
});

it("initializes RTF kerning without authored run properties or a styles part", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode(docxDocumentPrefix + '<w:p><w:r><w:t>Implicit</w:t></w:r></w:p>' + docxDocumentSuffix)});
  const rtf = await convert(input);
  assert.match(rtf, /\\kerning1[^{}]* Implicit}/);
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on kerning conversion ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("AVATAR To WA Yo", '<w:kern w:val="96"/>')}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
  else assert.equal((await operation).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
