import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-prefix.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, source: string, target: string, route: "sync" | "async" | "file" | "command") {
  const original = input.slice(), path = `/input.${source}`, files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "--outdir", "/output", path];
  try {
    await writeFuseFile(fs, path, input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, path), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
function checkEditable(output: Uint8Array, target: string) {
  const sample = cases.find(c => c.target === target)!, docx = target === "docx", parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs);
  if (docx) {
    const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    assert.deepEqual(numbering.filter(n => n.name === "w:lvlText").map(n => attr(n, "w:val")), [sample.pattern]);
    assert.deepEqual(numbering.filter(n => n.name === "w:start").map(n => attr(n, "w:val")), ["9"]);
    assert.deepEqual(paragraphs.map(p => [...elements(p)].some(n => n.name === "w:numPr")), [true, true, false]);
  } else {
    const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const levels = styles.filter(n => n.name === "text:list-level-style-number");
    assert.ok(levels.length);
    for (const level of levels) {
      assert.equal(attr(level, "style:num-prefix"), sample.prefix);
      assert.equal(attr(level, "style:num-suffix"), sample.suffix);
      assert.equal(attr(level, "text:start-value"), "9");
    }
    const flow = nodes.find(n => n.name === "office:text")!;
    assert.equal(flow.children.at(-1)!.name, "text:p");
    assert.equal(nodes.filter(n => n.name === "text:list-item").length, 2);
  }
}
const pdfText = (output: Uint8Array) => PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode.trim()).join("");
// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// The placeholder is at offset 2 in levelnumbers; parentheses belong to the list, not body runs.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`retains literal RTF list parentheses in ${sample.target} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.sha256);
  const output = await convert(encode(sample.rtf), "rtf", sample.target, route);
  if (sample.target !== "pdf") checkEditable(output, sample.target);
  else {
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    const expected = sample.glyphs!.filter(g => g.c.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.x) < 0.02, `${glyph.unicode} x`);
      assert.ok(Math.abs(792 - glyph.baselineY - expected[index]!.y) < 0.02, `${glyph.unicode} y`);
    }
  }
});
for (const route of ["async", "command"] as const)
it(`retains the list template through the ${route} API`, async () => {
  checkEditable(await convert(encode(cases[0]!.rtf), "rtf", "docx", route), "docx");
});
for (const source of ["docx", "odt"])
it(`retains list parentheses when reopening ${source}`, async () => {
  const sample = cases.find(c => c.target === source)!;
  const output = await convert(encode(sample.rtf), "rtf", source, "file");
  const target = source === "docx" ? "odt" : "docx";
  checkEditable(await convert(output, source, target, "file"), target);
  assert.equal(pdfText(await convert(output, source, "pdf", "file")), "(9)Firstitem.(10)Seconditem.AFTER.");
});
