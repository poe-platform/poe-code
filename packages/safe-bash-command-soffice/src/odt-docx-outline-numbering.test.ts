import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const child = (node: XmlElement, name: string) => node.children.find(n => n.localName === name)!;
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

it("keeps outline starts and selected ancestor levels independent of ordinary lists", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles>
    <text:outline-style><text:outline-level-style text:level="1" style:num-format="1" text:start-value="3" style:num-suffix="."/>
    <text:outline-level-style text:level="2" style:num-format="a" text:start-value="2" text:display-levels="1" style:num-suffix=")"/>
    <text:outline-level-style text:level="3" style:num-format="1" text:start-value="4" text:display-levels="2" style:num-prefix="(" style:num-suffix=")"/>
    <text:outline-level-style text:level="10" style:num-format=""/></text:outline-style>
    <text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" text:start-value="7" style:num-suffix="."/></text:list-style>
    </office:automatic-styles><office:body><office:text>
    <text:h text:outline-level="1">Parent</text:h><text:h text:outline-level="2">Child</text:h><text:h text:outline-level="3">Grandchild</text:h>
    <text:list text:style-name="L"><text:list-item><text:p>Ordinary</text:p></text:list-item></text:list>
    <text:h text:outline-level="1">Next</text:h><text:h text:outline-level="2">Restart</text:h><text:h text:outline-level="3">Again</text:h><text:h text:outline-level="10">Unnumbered</text:h>
    </office:text></office:body></office:document-content>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const io = {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
    assert.equal((await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], io)).exitCode, 0);
    assert.equal((await runSofficeFileCli(["--convert-to", "txt", "/input.docx"], io)).exitCode, 0);
    const text = new TextDecoder().decode(await readFuseFile(fs, "/input.txt"));
    for (const line of ["3. Parent", "b) Child", "(b.4) Grandchild", "7. Ordinary", "4. Next", "b) Restart", "(b.4) Again", "Unnumbered"]) assert.ok(text.includes(line), text);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally { await fs.destroy(); }
});
const headings = ["Alpha Chapter", "Beta Section", "Gamma Chapter", "Delta Section"];
// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports and PDF rereads.
// Original input archive SHA-256: daf9374d26ae45f934f2c2e73173fcf90baecdfeee7d3bf5bdc6046a7926cfd2.
// Chapter-field display normalization is intentionally outside this comparison.
const expectations = {
  arabic: {formats: ["decimal", "decimal"], patterns: ["%1.", "%1.%2."], labels: ["1.", "1.1.", "2.", "2.1."]},
  mixed: {formats: ["upperRoman", "lowerLetter"], patterns: ["(%1)", "(%1.%2)"], labels: ["(I)", "(I.a)", "(II)", "(II.a)"]}
};
for (const cohort of ["arabic", "mixed"] as const) for (const font of ["arial", "courier", "times"]) {
  for (const mode of ["plain", "name", "number", "number-and-name", "plain-number", "plain-number-and-name"]) {
    it(`keeps live outline labels in ${cohort}/${font}/${mode}`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-outline-numbering/${cohort}-${font}-${mode}.odt`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        let diagnostic = "";
        const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
        assert.equal(result.exitCode, 0, diagnostic);
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
        const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
        const xml = (name: string) => { assert.ok(parts.has(name), name); return parseXml(new TextDecoder().decode(parts.get(name))); };
        const numbering = xml("word/numbering.xml");
        assert.ok(xml("[Content_Types].xml").children.some(n => attr(n, "PartName") === "/word/numbering.xml" && attr(n, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"));
        assert.ok(xml("word/_rels/document.xml.rels").children.some(n => attr(n, "Target") === "numbering.xml" && attr(n, "Type")?.endsWith("/numbering")));
        const expected = expectations[cohort];
        const paragraphs = [...elements(xml("word/document.xml"))].filter(p => p.localName === "p" && child(child(p, "pPr"), "outlineLvl"));
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), headings);
        const ids = paragraphs.map((p, index) => {
          assert.equal(attr(child(child(child(p, "pPr"), "rPr"), "color"), "val"), "3466A3", "outline labels inherit heading color");
          const properties = child(child(p, "pPr"), "numPr");
          assert.ok(properties, "heading must reference editable numbering");
          const depth = index % 2, id = attr(child(properties, "numId"), "val");
          assert.equal(attr(child(properties, "ilvl"), "val"), String(depth));
          const num = numbering.children.find(n => n.localName === "num" && attr(n, "numId") === id)!;
          const definition = numbering.children.find(n => n.localName === "abstractNum" && attr(n, "abstractNumId") === attr(child(num, "abstractNumId"), "val"))!;
          assert.equal(attr(child(definition, "multiLevelType"), "val"), "multilevel");
          const rule = definition.children.find(n => n.localName === "lvl" && attr(n, "ilvl") === String(depth))!;
          assert.equal(attr(child(rule, "numFmt"), "val"), expected.formats[depth]);
          assert.equal(attr(child(rule, "lvlText"), "val"), expected.patterns[depth]);
          assert.equal(attr(child(rule, "start"), "val"), "1");
          assert.equal(attr(child(rule, "suff"), "val"), "space");
          return id;
        });
        assert.equal(new Set(ids).size, 1, "all heading levels share one numbering instance");
        const reread = await runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {filesystem: fs, stdout, stderr});
        assert.equal(reread.exitCode, 0, diagnostic);
        const text = new TextDecoder().decode(await readFuseFile(fs, "/input.txt"));
        for (const [index, heading] of headings.entries()) assert.ok(text.includes(`${expected.labels[index]} ${heading}`), text);
      } finally { await fs.destroy(); }
    });
  }
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves outline source and previous output on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-outline-numbering/mixed-arial-plain.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous DOCX"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
