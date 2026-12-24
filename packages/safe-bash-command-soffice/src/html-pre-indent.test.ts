import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import cases from "./html-pre-indent-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. PRE source newlines
// restart signed first-line indentation; soft wraps and ordinary P/BR do not.
// Right margins narrow the alignment area for PRE as well as ordinary P.
// Compare positions relative to Before to exclude the page-origin rounding.
for (const sample of cases) test(`HTML pre indentation matches recorded Writer output: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["txt", "pdf"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const lines = new Map<number, {text: string; left: number}>();
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, origin = glyphs[0]!.matrix[4];
        for (const glyph of glyphs) {
          if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, {text: "", left: Math.round((glyph.matrix[4] - origin) * 100) / 100});
          lines.get(glyph.baselineY)!.text += glyph.unicode;
        }
        assert.deepEqual([...lines.values()].map(line => ({...line, text: line.text.trimEnd()})),
          sample.lines.map(line => ({...line, text: line.text.trimEnd()})));
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
  } finally {await fs.destroy();}
});

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;

for (const format of ["docx", "odt"] as const) for (const name of ["layout-indent18", "layout-hang18", "indent-controls-first18", "indent-controls-p-break"]) {
  test(`HTML pre retains source-line paragraphs and signed indentation in ${format}: ${name}`, async () => {
    const sample = cases.find(sample => sample.name === name)!, input = new TextEncoder().encode(sample.html);
    const files = new Map([["/input.html", input]]);
    const result = await runSofficeCli(["--convert-to", format, "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const parts = readZipArchiveEntries(files.get(`/input.${format}`)!);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml"))))];
    const paragraphs = nodes.filter(node => node.name === (format === "docx" ? "w:p" : "text:p"));
    const ordinary = name.endsWith("p-break"), expected = sample.text.trimEnd().split("\n");
    assert.equal(paragraphs.length, ordinary ? 3 : expected.length, "source lines are editable paragraphs, soft wraps are not");
    const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
    for (const [index, paragraph] of paragraphs.entries()) {
      const target = index > 0 && index < paragraphs.length - 1;
      const hanging = name === "layout-hang18";
      const properties = format === "docx" ? [...elements(paragraph)].find(node => node.name === "w:ind")
        : styles.get(attr(paragraph, "text:style-name"))?.children.find(node => node.name === "style:paragraph-properties");
      const left = format === "docx" ? Number(properties && attr(properties, "w:left") || 0) / 20
        : odtLength(properties && attr(properties, "fo:margin-left") || "0pt");
      const first = format === "docx" ? (Number(properties && attr(properties, "w:firstLine") || 0) - Number(properties && attr(properties, "w:hanging") || 0)) / 20
        : odtLength(properties && attr(properties, "fo:text-indent") || "0pt");
      assert.deepEqual([left, first], target ? hanging ? [24, -18] : [0, 18] : [0, 0]);
    }
    if (ordinary) assert.equal(nodes.filter(node => node.name === (format === "docx" ? "w:br" : "text:line-break")).length, 2);
    else {
      const reread = await runSofficeCli(["--convert-to", "txt", `/input.${format}`], files);
      assert.equal(reread.exitCode, 0, reread.stderr);
      assert.equal(new TextDecoder().decode(files.get("/input.txt")), sample.text);
    }
    assert.deepEqual(files.get("/input.html"), input);
  });
}
