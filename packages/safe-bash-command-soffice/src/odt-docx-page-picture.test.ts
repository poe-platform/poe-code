import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/odt-docx-page-picture/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains page-relative DOCX picture geometry and page (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-page-picture/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const paragraphs = nodes.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
    const pageBreaks = nodes.filter(node => node.localName === "pageBreakBefore");
    assert.equal(pageBreaks.length, 1, "retain the authored second page");
    assert.ok([...elements(paragraphs[2]!)].includes(pageBreaks[0]!));
    const drawings = nodes.filter(node => node.localName === "drawing");
    assert.equal(drawings.length, expected.pictures.length);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const images = relationships.children.filter(node => attribute(node, "Type")?.endsWith("/image"));
    assert.equal(images.length, expected.pictures.length);
    for (const [index, picture] of expected.pictures.entries()) {
      const drawing = drawings[index]!;
      assert.ok([...elements(paragraphs[picture.paragraph]!)].includes(drawing), "keep the owning paragraph");
      const holder = drawing.children[0]!;
      assert.equal(holder.localName, picture.holder);
      for (const [name, value] of Object.entries(picture.attrs)) assert.equal(attribute(holder, name), value, name);
      const children = [...elements(holder)];
      for (const extent of ["extent", "ext"]) {
        const node = children.find(n => n.localName === extent);
        for (const [name, value] of Object.entries(picture.extent)) assert.equal(attribute(node, name), value, extent);
      }
      assert.deepEqual(children.filter(n => n.localName === "posOffset").map(n => n.text), picture.position);
      if (picture.holder === "anchor") {
        for (const axis of ["positionH", "positionV"]) assert.equal(attribute(children.find(n => n.localName === axis), "relativeFrom"), "page");
        const simple = children.find(n => n.localName === "simplePos");
        assert.equal(attribute(simple, "x"), "0");
        assert.equal(attribute(simple, "y"), "0");
        assert.equal(children.filter(n => n.localName.startsWith("wrap")).length, 1);
        assert.ok(children.some(n => n.localName === "wrapNone"), "floating pictures must not displace text");
      }
      const relationship = images.find(n => attribute(n, "Id") === attribute(children.find(n => n.localName === "blip"), "embed"));
      assert.ok(relationship);
      const media = parts.get(`word/${attribute(relationship, "Target")}`)!;
      assert.equal(createHash("sha256").update(media).digest("hex"), picture.mediaSHA256);
      const sourceImage = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"));
      assert.deepEqual(media, sourceImage![1]);
    }
    if (expected.file.endsWith("-page2.odt")) {
      const result = await runSofficeFileCli(["--convert-to", "pdf", "--outdir", "/output", "/output/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 2);
      const pages = pdf.extractPages();
      assert.deepEqual([0, 1].map(i => pdf.getPage(i).evaluateDisplayList().images.length), [0, 1]);
      assert.deepEqual(pdf.getPage(1).evaluateDisplayList().images[0]!.matrix, [72, 0, 0, 36, 144, pdf.getPage(1).height - 108 - 36]);
      assert.deepEqual(pages.map(p => p.blocks.flatMap(b => b.lines.map(l => l.text))), [["Alpha Gamma", "Body marker"], ["Second page marker"]]);
    }
  } finally { await fs.destroy(); }
});

for (const breakAt of ["before", "after"]) it(`assigns multiple pictures forwards and backwards across break-${breakAt}`, async t => {
  const write = PagedStorage.prototype.write;
  let largest = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    await write.call(this, position, bytes);
  });
  const fixture = await readFile(new URL("./fixtures/odt-docx-page-picture/png-page2.odt", import.meta.url));
  const [path, media] = [...readZipArchiveEntries(fixture)].find(([name]) => name.startsWith("Pictures/"))!;
  const frame = (name: string, page: number, anchor = "page") => `<draw:frame draw:name="${name}" text:anchor-type="${anchor}" text:anchor-page-number="${page}" svg:x="144pt" svg:y="108pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="${path}"/></draw:frame>`;
  const source = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-${breakAt}="page"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Break">First${frame("ForwardA", 2)}${frame("ForwardB", 2)}</text:p><text:p${breakAt === "before" ? ' text:style-name="Break"' : ""}>Second<draw:a xlink:href="https://example.com/picture">${frame("Backward", 1)}</draw:a>${frame("SamePage", 2)}${frame("Inline", 1, "as-char")}</text:p></office:text></office:body></office:document-content>`),
    [path]: media
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const paragraphs = nodes.filter(n => n.localName === "p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["First", "Second"]);
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "docPr").map(n => attribute(n, "name"))), [["Backward"], ["ForwardA", "ForwardB", "SamePage", "Inline"]]);
    const click = [...elements(paragraphs[0]!)].find(n => n.localName === "hlinkClick");
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).children;
    assert.equal(attribute(relationships.find(n => attribute(n, "Id") === attribute(click, "id")), "Target"), "https://example.com/picture");
    assert.equal(nodes.filter(n => n.localName === "anchor").length, 4);
    assert.equal(nodes.filter(n => n.localName === "inline").length, 1);
    assert.ok(largest <= 16384, `largest storage write: ${largest}`);
  } finally { await fs.destroy(); }
});
