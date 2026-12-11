import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxMetadata, docxDocumentPrefix, docxDocumentSuffix } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, size?: number, base = "", type = "paragraph", fallback = false) =>
  `<w:style w:type="${type}" w:styleId="${id}"${fallback ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`}</w:rPr></w:style>`;
const document = (body: string, styles = "") => createStoredZipArchive(Object.fromEntries(Object.entries({
  ...docxMetadata,
  "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix,
  "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`
}).map(([name, text]) => [name, encode(text)])));
const defaults = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="26"/></w:rPr></w:rPrDefault></w:docDefaults>';

async function convert(input: Uint8Array, route: "command" | "file" = "command", filter = "rtf") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", filter, "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "--outdir", "/output", "/output/input.rtf"], {filesystem: fs, stdout, stderr})).exitCode, 0, diagnostic);
  return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
}

for (const route of ["command", "file"] as const) for (const filter of ["rtf", "rtf:Rich Text Format"]) for (const [name, size] of [["docx-font-arial", 12], ["docx-rtf-size24", 24]] as const)
it(`preserves the supplied ${size}pt DOCX in RTF (${route}, ${filter})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtf-sizes/${name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route, filter);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Font metric marker");
  assert.deepEqual([...new Set(glyphs.map(g => g.fontSize))], [size]);
});

for (const [label, definitions, paragraph, properties, surrounding, target] of [
  ["document defaults", defaults, "", "", 13, 13],
  ["default paragraph", defaults + style("Normal", 24, "", "paragraph", true), "", "", 24, 24],
  ["paragraph basedOn", defaults + style("Base", 24) + style("Child", undefined, "Base"), "Child", "", 24, 24],
  ["nearest paragraph size", defaults + style("Base", 24) + style("Child", 16, "Base"), "Child", "", 16, 16],
  ["character basedOn", style("Normal", 24, "", "paragraph", true) + style("Base", 18, "", "character") + style("Child", undefined, "Base", "character"), "", '<w:rStyle w:val="Child"/>', 24, 18],
  ["direct override", defaults + style("Named", 20) + style("Character", 24, "", "character"), "Named", '<w:rStyle w:val="Character"/><w:sz w:val="17"/>', 20, 8.5],
  ["unsized character style", defaults + style("Named", 20) + style("Character", undefined, "", "character"), "Named", '<w:rStyle w:val="Character"/>', 20, 20]
] as const) it(`retains ${label} across adjacent RTF runs`, async () => {
  const input = document(`<w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr>${run("Before")}${run("Target", properties)}${run("After")}</w:p>`, definitions);
  const glyphs = await convert(input);
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize]),
    [["Before", surrounding], ["Target", target], ["After", surrounding]].flatMap(([text, size]) => Array.from(text as string, char => [char, size])));
});

it("retains adjacent explicit sizes and resets after the run", async () => {
  const parts = [["Small", 8.5], ["Large", 24], ["Normal", 12], ["Tiny", 6]] as const;
  const glyphs = await convert(document(`<w:p>${parts.map(([text, size]) => run(text, `<w:sz w:val="${size * 2}"/>`)).join("")}</w:p>`));
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize]), parts.flatMap(([text, size]) => [...text].map(char => [char, size])));
});

it("preserves sizes in table cells without leaking into following paragraphs", async () => {
  const cell = (text: string, size: number) => `<w:tc><w:p>${run(text, `<w:sz w:val="${size * 2}"/>`)}</w:p></w:tc>`;
  const glyphs = await convert(document(`<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4320"/><w:gridCol w:w="4320"/></w:tblGrid><w:tr>${cell("Small", 8.5)}${cell("Large", 24)}</w:tr></w:tbl><w:p>${run("After")}</w:p>`));
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize]),
    [["Small", 8.5], ["Large", 24], ["After", 12]].flatMap(([text, size]) => [...text as string].map(char => [char, size])));
});
