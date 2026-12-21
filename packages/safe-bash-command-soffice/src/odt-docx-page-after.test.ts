import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    return [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  } finally {await fs.destroy();}
}
const pageBreaks = (paragraph: XmlElement) => [...elements(paragraph)].filter(n => n.localName === "br" && attribute(n, "type") === "page");

// Recorded with @matbee/libreoffice-converter 2.7.2: trailing page breaks
// in First/Resume give [First], [Reset, Resume], [Final]. A nearer before=auto
// masks default after=page because both attributes resolve one break property.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]] as const) {
  for (const mode of ["direct", "inherited", "default", "masked-default"]) for (const enabled of [0, 1]) {
    it(`preserves ODT page breaks after paragraphs and resets (${font}, ${mode}, ${enabled})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-page-after/${font}-${mode}-${enabled}.odt`, import.meta.url)));
      const paragraphs = await convert(input);
      const active = enabled && mode !== "masked-default" ? 1 : 0;
      assert.deepEqual(paragraphs.map(p => pageBreaks(p).length), [active, 0, active, 0]);
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["First 1", "Reset 1", "Resume 1", "Final 1"]);
      assert.ok(paragraphs.every(p => ![...elements(p)].some(n => n.localName === "pageBreakBefore")));
      for (const p of paragraphs) {
        if (pageBreaks(p).length) assert.equal(p.children.at(-1)?.children.at(-1)?.localName, "br");
        for (const run of [...elements(p)].filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
          const properties = run.children.find(n => n.localName === "rPr")!.children;
          assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), family);
          assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
          assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
        }
      }
    });
  }
}

it("retains after-breaks on headings and empty paragraphs through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="After" style:family="paragraph"><style:paragraph-properties fo:break-after="page"/></style:style><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="After"><style:paragraph-properties fo:break-before="auto"/></style:style><style:style style:name="Before" style:family="paragraph" style:parent-style-name="After"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:h text:style-name="After">Heading</text:h><text:p text:style-name="Reset">Reset</text:p><text:p text:style-name="After"/><text:p text:style-name="Before">Before</text:p><text:p text:style-name="After">Last</text:p></office:text></office:body></office:document-content>')});
  const paragraphs = await convert(input, "file");
  assert.deepEqual(paragraphs.map(p => pageBreaks(p).length), [1, 0, 1, 0, 1]);
  assert.deepEqual(paragraphs.map(p => [...elements(p)].some(n => n.localName === "pageBreakBefore")), [false, false, false, true, false]);
  assert.ok([...elements(paragraphs[0]!)].some(n => n.localName === "outlineLvl"));
});
