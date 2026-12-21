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
const keepNext = (paragraph: XmlElement) => {
  const keep = paragraph.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "keepNext");
  return keep === undefined ? undefined : !["false", "0", "off"].includes(attribute(keep, "val") ?? "true");
};

// Recorded with @matbee/libreoffice-converter 2.7.2: TargetA/TargetC move to
// pages 2/6 when enabled; TargetB's explicit reset leaves it on page 3.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]] as const) {
  for (const mode of ["direct", "inherited", "default"]) for (const enabled of [0, 1]) {
    it(`preserves ODT keep-with-next and resets (${font}, ${mode}, ${enabled})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-keep-next/${font}-${mode}-${enabled}.odt`, import.meta.url)));
      const paragraphs = await convert(input);
      assert.deepEqual(paragraphs.map(keepNext), [false, Boolean(enabled), false, false, false, false, false, Boolean(enabled), false]);
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["A", "B", "C"].flatMap(block => [Array.from({length: 5}, (_, i) => `Intro${block} ${i + 1}`).join(""), `Target${block} 1`, `Following${block} 1Following${block} 2`]));
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "br").length), [4, 0, 1, 4, 0, 1, 4, 0, 1]);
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

it("keeps implicit headings and resolves automatic keep rules without styles.xml through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Keep" style:family="paragraph"><style:paragraph-properties fo:keep-with-next="always"/></style:style><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Keep"><style:paragraph-properties fo:keep-with-next="auto"/></style:style></office:automatic-styles><office:body><office:text><text:h>Heading</text:h><text:p>Body</text:p><text:p text:style-name="Keep">Kept</text:p><text:h text:style-name="Reset">Reset</text:h><text:p text:style-name="Keep">Kept again</text:p></office:text></office:body></office:document-content>')});
  assert.deepEqual((await convert(input, "file")).map(keepNext), [true, undefined, true, false, true]);
});
