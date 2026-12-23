import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, runSofficeFileCli, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-tab-leaders/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
const texts = ["First\t12.34", "Reset\t5.67", "Again\t890.12"];

// Exact ODT inputs and compact expectations recorded with
// @matbee/libreoffice-converter 2.7.2 WASM. Custom fills normalize away in
// editable exports but remain visible in direct PDF output.
for (const sample of recorded) for (const format of ["docx", "pdf", "rtf"] as const) {
  it(`retains tab leaders in ${format}: ${sample.file}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-leaders/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", format, "/input.odt"];
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
      const output = await readFuseFile(fs, `/input.${format}`);
      if (format === "docx") {
        const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
        const paragraphs = [...elements(xml)].filter(node => node.localName === "p");
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "r").flatMap(run => run.children).map(node => node.localName === "tab" ? "\t" : node.text).join("")), texts);
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "tab" && attribute(node, "pos")).map(node => ({position: attribute(node, "pos"), alignment: attribute(node, "val"), leader: attribute(node, "leader") ?? "none"}))), [sample.leader, "none", sample.leader].map(leader => [{position: "4800", alignment: sample.alignment, leader}]));
      } else if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const lines = new Map<number, string>();
        for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
        const actual = [...lines.values()];
        assert.equal(actual.length, 3);
        for (const [index, expected] of sample.pdf!.entries()) {
          const [label, value] = texts[index]!.split("\t") as [string, string];
          assert.ok(actual[index]!.startsWith(label));
          assert.ok(actual[index]!.endsWith(value));
          const fill = actual[index]!.slice(label.length, -value.length);
          const referenceFill = expected.slice(label.length, -value.length);
          // Existing PDF font substitution can change glyph counts. Verify the
          // recorded fill and reset without changing unrelated font metrics.
          assert.deepEqual([...new Set(fill)], [...new Set(referenceFill)]);
          if (sample.leader === "none") assert.equal(fill, referenceFill);
        }
        assert.ok(glyphs.every(glyph => glyph.fontSize === 18));
        for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
        if (sample.pdf[0] !== "First12.34") {
          const parts = sample.file.split("-");
          const plainFile = sample.file.startsWith("odt-docx-") ? [...parts.slice(0, -1), "none.odt"].join("-") : `odt-tab-leader-rules-${parts[4]}-none.odt`;
          const plain = new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-leaders/${plainFile}`, import.meta.url)));
          await writeFuseFile(fs, "/plain.odt", plain);
          assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/plain.odt"], {filesystem: fs,
            stdout: {async write() {}}, stderr: {async write() {}}})).exitCode, 0);
          const plainGlyphs = PdfDocument.load(await readFuseFile(fs, "/plain.pdf")).getPage(0).evaluateDisplayList().glyphs;
          const anchors = glyphs.filter((glyph, index) => {
            const row = [...lines.keys()].indexOf(glyph.baselineY);
            const rowStart = glyphs.findIndex(other => other.baselineY === glyph.baselineY);
            const [label, value] = texts[row]!.split("\t") as [string, string];
            return index - rowStart < label.length || index - rowStart >= actual[row]!.length - value.length;
          });
          assert.deepEqual(anchors.map(glyph => [glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color, ...glyph.matrix]),
            plainGlyphs.map(glyph => [glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color, ...glyph.matrix]));
        }
      } else {
        const paragraphs: {leader: string; alignment: string; position: number; tabs: number}[] = [];
        let current = {leader: "none", alignment: "left", position: 0, tabs: 0};
        for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
          if (token.kind !== "control") continue;
          if (token.name === "pard") current = {leader: "none", alignment: "left", position: 0, tabs: 0};
          if (token.name === "tldot" || token.name === "tlul" || token.name === "tlth") current.leader = token.name;
          if (token.name === "tqr") current.alignment = "right";
          if (token.name === "tqc") current.alignment = "center";
          if (token.name === "tqdec") current.alignment = "decimal";
          if (token.name === "tx") current.position = token.parameter!;
          if (token.name === "tab") current.tabs++;
          if (token.name === "par") paragraphs.push(current);
        }
        // Writer saves hyphen as tlth, which its importer reads as underscore.
        // Middle-dot and arbitrary characters have no supported RTF leader.
        const leader = sample.leader === "dot" ? "tldot" : sample.leader === "hyphen" ? "tlth" : sample.leader === "underscore" ? "tlul" : "none";
        assert.deepEqual(paragraphs, [leader, "none", leader].map(leader => ({leader, alignment: sample.alignment, position: 4800, tabs: 1})));
      }
    } finally {await fs.destroy();}
  });
}

for (const format of ["docx", "pdf", "rtf"] as const) for (const failure of ["output limit", "cancel publication"] as const) {
  it(`preserves tabbed input and previous ${format} on ${failure}`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-tab-leaders/odt-docx-tab-leader-clean-arial-direct-right-custom.odt", import.meta.url)));
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, `/input.${format}`, previous);
      await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.odt"], {filesystem: fs,
        signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
        stdout: {async write() {}}, stderr: {async write() {}}}));
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(backing, `/input.${format}`), previous);
      assert.equal((await readFuseDirectory(backing, "/")).length, 2);
    } finally {await backing.destroy();}
  });
}
