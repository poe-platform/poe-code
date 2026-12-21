import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
// Saved DOCX properties from @matbee/libreoffice-converter 2.7.2.
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-cell-fill/reference.json", import.meta.url), "utf8")) as Record<string, ({fill: string; val: string} | null)[]>;
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]] as const) {
  it(`retains solid ODT cell fills and unfilled neighbors (${font})`, async () => {
    let plain: XmlElement[] | undefined;
    const glyphs = [];
    for (const color of ["absent", "transparent", "white", "yellow", "red", "black"]) {
      const name = `${font}-${color}`;
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-cell-fill/${name}.odt`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        let stderr = "";
        const result = await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
          ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
        const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
        const cells = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "tc");
        assert.equal(cells.length, 4);
        assert.deepEqual(cells.map(cell => {
          const shading = cell.children.find(n => n.localName === "tcPr")?.children.find(n => n.localName === "shd");
          return shading ? {fill: attribute(shading, "fill"), val: attribute(shading, "val")} : null;
        }), reference[name]!.map(shading => shading ? {fill: shading.fill, val: shading.val} : null), name);
        assert.deepEqual(cells.map(cell => [...elements(cell)].filter(n => n.localName === "t").map(n => n.text).join("")), ["A1", "B1", "A2", "B2"].map(label => `${label} alpha beta gamma.`));
        const paragraphs = cells.flatMap(cell => cell.children.filter(n => n.localName === "p"));
        for (const run of paragraphs.flatMap(p => [...elements(p)].filter(n => n.localName === "r"))) {
          const properties = run.children.find(n => n.localName === "rPr")!.children;
          assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), family);
          assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
          assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
        }
        plain ??= paragraphs;
        assert.deepEqual(paragraphs, plain, "Cell shading leaves text and paragraph properties unchanged");
        if (font === "arial" && (color === "absent" || color === "yellow")) {
          const rendered = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
          assert.equal(rendered.exitCode, 0);
          const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
          glyphs.push(display.glyphs);
          assert.deepEqual(display.glyphs, glyphs[0]);
          const fills = display.paths.filter(path => path.fillColor);
          assert.equal(fills.length, color === "yellow" ? 2 : 0);
          // Saved reference rectangles, rounded to 0.01pt. Writer shortens the
          // trailing edges by one twip; allow that 0.05pt paint-edge difference.
          const bounds = [[54, 74.70, 305.95, 95.35], [306, 95.40, 557.95, 116.05]];
          for (const [index, fill] of fills.entries()) {
            assert.deepEqual(fill.fillColor, {r: 1, g: 1, b: 0});
            assert.equal(fill.segments.length, 1);
            const rect = fill.segments[0]!;
            assert.ok(rect.kind === "rect");
            const actual = [rect.x, 792 - rect.y - rect.height, rect.x + rect.width, 792 - rect.y];
            actual.forEach((value, coordinate) => assert.ok(Math.abs(value - bounds[index]![coordinate]!) < 0.051));
          }
        }
      } finally {await fs.destroy();}
    }
  });
}


it("retains direct shading without text styles or styles.xml through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Fill" style:family="table-cell"><style:table-cell-properties fo:background-color="#123abc"/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell table:style-name="Fill"><text:p>Color</text:p></table:table-cell><table:table-cell><text:p>Plain</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>')});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.deepEqual(nodes.filter(n => n.localName === "shd").map(n => attribute(n, "fill")), ["123ABC"]);
    assert.deepEqual(nodes.filter(n => n.localName === "t").map(n => n.text), ["Color", "Plain"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves shaded cell source and destination on DOCX ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-cell-fill/arial-black.odt", import.meta.url))), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel shaded cell conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
