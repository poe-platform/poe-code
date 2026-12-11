import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(width: string, height: string, orientation: string, header = false) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Child">Page size</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles><style:page-layout style:name="Unused"><style:page-layout-properties fo:page-width="1in" fo:page-height="2in"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="${width}" fo:page-height="${height}"${orientation ? ` style:print-orientation="${orientation}"` : ""}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Unused"/><style:master-page style:name="Selected" style:page-layout-name="Layout">${header ? "<style:header><text:p>Header</text:p></style:header>" : ""}</style:master-page></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  const body = parseXml(new TextDecoder().decode(parts.get("word/document.xml"))).children.find(node => node.localName === "body")!;
  const sections = body.children.filter(node => node.localName === "sectPr");
  assert.equal(sections.length, 1);
  assert.equal(body.children.at(-1), sections[0]);
  const sizes = sections[0]!.children.filter(node => node.localName === "pgSz");
  assert.equal(sizes.length, 1);
  return {parts, section: sections[0]!, size: Object.fromEntries(sizes[0]!.attributes.map(attr => [attr.localName, attr.value]))};
}
for (const route of ["command", "file"] as const) {
  for (const [width, height, orientation, twips] of [
    ["5in", "7in", "portrait", [7200, 10080]],
    ["7in", "5in", "landscape", [10080, 7200]],
    ["8.5in", "11in", "portrait", [12240, 15840]],
    ["177.8mm", "12.7cm", "landscape", [10080, 7200]],
    ["7in", "7in", "landscape", [10080, 10080]],
    ["5in", "7in", "", [7200, 10080]]
  ] as const) it(`preserves selected ${width} × ${height} ${orientation} page layout in DOCX (${route})`, async () => {
    const {size} = await convert(document(width, height, orientation), route);
    assert.equal(size.w, String(twips[0]));
    assert.equal(size.h, String(twips[1]));
    assert.equal(size.orient ?? "portrait", orientation || "portrait");
  });
  it(`preserves the supplied 5 × 7 inch ODT page in DOCX (${route})`, async () => {
    const {size} = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-page-size.odt", import.meta.url))), route);
    assert.equal(size.w, "7200");
    assert.equal(size.h, "10080");
  });
}
it("keeps the header reference and dimensions together in the DOCX section", async () => {
  const {parts, section, size} = await convert(document("7in", "5in", "landscape", true), "command");
  assert.deepEqual(size, {w: "10080", h: "7200", orient: "landscape"});
  assert.deepEqual(section.children.map(node => node.localName), ["headerReference", "pgSz"]);
  assert.ok(parts.has("word/header1.xml"));
});
