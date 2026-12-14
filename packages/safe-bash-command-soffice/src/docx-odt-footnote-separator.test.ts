import assert from "node:assert/strict";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const recordedSettings = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-footnote-separator/settings.json", import.meta.url), "utf8")) as Record<string, string>;
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

// Actual LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// reopens Word-compatible notes with a 144pt separator, clamped to
// the print width. The recorded settings preserve modern ODT layout defaults
// while enabling Word separators; omitting them activates legacy line spacing.
for (const [width, size, family, count, route] of [
  [180, 12, "Arial", 1, "command"], [360, 12, "Arial", 1, "async"],
  [612, 12, "Arial", 1, "async"], [792, 12, "Arial", 1, "file"],
  [612, 8, "Times New Roman", 3, "async"], [612, 18, "Courier New", 3, "async"]] as const) {
  it(`retains the Word separator context at ${width}pt, ${family} ${size}pt, ${count} notes (${route})`, async () => {
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
      "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${Array.from({length: count}, (_, i) => `<w:p>${i === 2 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ""}<w:r><w:t>Body</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${i + 1}"/></w:r></w:p>`).join("")}<w:sectPr><w:pgSz w:w="${width * 20}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="720" w:right="720"/></w:sectPr></w:body></w:document>`,
      "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="276" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:style></w:styles>`,
      "word/footnotes.xml": `<w:footnotes xmlns:w="${w}">${Array.from({length: count}, (_, i) => `<w:footnote w:id="${i + 1}"><w:p><w:r><w:footnoteRef/><w:t>NOTE</w:t></w:r></w:p></w:footnote>`).join("")}</w:footnotes>`,
      "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>'
    }).map(([name, text]) => [name, encode(text)])));
    const original = source.slice(), files = new Map([["/source.docx", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/source.docx", source);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
    const parts = readZipArchiveEntries(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
    assert.ok(parts.has("settings.xml"), "footnotes need the Word separator settings");
    const settings = [...elements(parseXml(decode(parts.get("settings.xml"))))];
    assert.deepEqual(Object.fromEntries(settings.filter(node => node.localName === "config-item").map(node => [attr(node, "name"), node.text])), {...recordedSettings, TabOverMargin: "true", AddParaTableSpacing: "false", AddParaTableSpacingAtStart: "true"});
    const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
    const standard = styles.find(node => node.localName === "style" && attr(node, "name") === "Standard")!;
    assert.ok(standard, "the separator uses Word's Normal font");
    const font = standard.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(font, "font-size"), `${size}pt`);
    assert.equal(attr(font, "font-family"), family === "Courier New" ? "Liberation Mono" : family);
    const layout = styles.find(node => node.localName === "page-layout-properties")!;
    assert.equal(attr(layout, "page-width"), `${width}pt`);
    const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
    assert.equal(content.filter(node => node.localName === "note").length, count);
    assert.deepEqual(content.filter(node => node.localName === "note-citation").map(node => node.text), Array.from({length: count}, (_, i) => String(i + 1)));
    assert.equal(content.filter(node => node.localName === "note-body").length, count);
    const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
    assert.ok(manifest.some(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml"));
    for (const node of [...content, ...styles]) {
      const name = attr(node, "style-name");
      if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
    }
  });
}
