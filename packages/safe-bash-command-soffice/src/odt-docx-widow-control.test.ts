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
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  } finally {await fs.destroy();}
}
const widowControl = (paragraph: XmlElement) => {
  const keep = paragraph.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "widowControl");
  return keep === undefined ? undefined : !["false", "0", "off"].includes(attribute(keep, "val") ?? "true");
};

// Recorded with @matbee/libreoffice-converter 2.7.2: positive fo:widows
// exports one boolean, also preventing orphans. TargetA/TargetC move to pages
// 2/6 in both geometries; TargetB's explicit zero still splits on pages 3/4.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]] as const) {
  for (const mode of ["direct", "inherited", "default"]) for (const geometry of ["widow", "orphan"]) for (const enabled of [0, 1]) {
    it(`preserves ODT widow control and resets (${font}, ${mode}, ${geometry}, ${enabled})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-widow-control/${font}-${mode}-${geometry}-${enabled}.odt`, import.meta.url)));
      const paragraphs = await convert(input);
      assert.deepEqual(paragraphs.map(widowControl), [false, Boolean(enabled), false, false, false, false, false, Boolean(enabled), false]);
      const intro = geometry === "widow" ? 4 : 5;
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["A", "B", "C"].flatMap(block => [Array.from({length: intro}, (_, i) => `Intro${block} ${i + 1}`).join(""), Array.from({length: 3}, (_, i) => `Target${block} ${i + 1}`).join(""), `Following${block} 1`]));
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "br").length), [intro - 1, 2, 0, intro - 1, 2, 0, intro - 1, 2, 0]);
      assert.deepEqual(paragraphs.map(p => [...elements(p)].some(n => n.localName === "pageBreakBefore")), [false, false, false, true, false, false, true, false, false]);
      for (const p of paragraphs) for (const run of [...elements(p)].filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
        const properties = run.children.find(n => n.localName === "rPr")!.children;
        assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), family);
        assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
        assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
      }
    });
  }
}

// The reference normalizes 2/2, 3/3 and 2/0 to true; 0/2 and 0/0 to false.
for (const geometry of ["widow", "orphan"]) for (const [counts, enabled] of [["two", true], ["three", true], ["widows-only", true], ["orphans-only", false], ["off", false]] as const) {
  it(`maps widow counts independently of orphan counts (${geometry}, ${counts})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-widow-control/arial-direct-${geometry}-${counts}.odt`, import.meta.url)));
    assert.deepEqual((await convert(input)).map(widowControl), [true, enabled, true]);
  });
}

it("resolves widow control without styles.xml through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Keep" style:family="paragraph"><style:paragraph-properties fo:widows="2"/></style:style><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Keep"><style:paragraph-properties fo:widows="0"/></style:style></office:automatic-styles><office:body><office:text><text:h>Heading</text:h><text:p>Body</text:p><text:p text:style-name="Keep">Kept</text:p><text:h text:style-name="Reset">Reset</text:h><text:p text:style-name="Keep">Kept again</text:p></office:text></office:body></office:document-content>')});
  assert.deepEqual((await convert(input, "file")).map(widowControl), [undefined, undefined, true, false, true]);
});
