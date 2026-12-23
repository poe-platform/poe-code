import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-separators.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"], fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.localName === "c")?.value ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function checkEditable(output: Uint8Array, sample: typeof cases[number]) {
  const docx = sample.target === "docx", plain = sample.variant === "plain", parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs);
  if (docx) {
    assert.equal(nodes.filter(n => n.name === "w:numPr").length, plain ? 0 : 2);
    assert.ok(![...elements(paragraphs.at(-1)!)].some(n => n.name === "w:numPr"));
    if (!plain) {
      const levels = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))].filter(n => n.name === "w:lvl");
      assert.equal(levels.length, 1);
      assert.equal(attr(levels[0]!.children.find(n => n.name === "w:suff") ?? levels[0]!, "w:val") ?? "tab", sample.separator);
      assert.equal(new Set(nodes.filter(n => n.name === "w:numId").map(n => attr(n, "w:val"))).size, 1);
    }
  } else {
    assert.equal(nodes.filter(n => n.name === "text:list-item").length, plain ? 0 : 2);
    assert.equal(nodes.find(n => n.name === "office:text")!.children.at(-1)!.name, "text:p");
    if (!plain) {
      const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
      const list = nodes.find(n => n.name === "text:list")!;
      const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
      const alignment = [...elements(style)].find(n => n.name === "style:list-level-label-alignment")!;
      assert.equal(attr(alignment, "text:label-followed-by"), sample.separator);
    }
  }
}
function checkPdf(output: Uint8Array, sample: typeof cases[number]) {
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const expected = sample.glyphs.filter(g => g.c.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.x) < 0.02, `${glyph.unicode} x: ${glyph.matrix[4]} vs ${expected[index]!.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected[index]!.y) < 0.02, `${glyph.unicode} y`);
  }
}
// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Exact source inputs, native separator metadata and PDF glyphs; no live reference tool.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`preserves list separators: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") checkPdf(output, sample); else checkEditable(output, sample);
});
for (const route of ["async", "command"] as const) for (const target of ["docx", "odt", "pdf"])
it(`preserves no separator through ${route} to ${target}`, async () => {
  const sample = cases.find(c => c.target === target && c.variant === "nothing")!;
  const output = await convert(sample.rtf, target, route);
  if (target === "pdf") checkPdf(output, sample); else checkEditable(output, sample);
});
for (const target of ["docx", "odt"]) for (const variant of ["tab", "space", "nothing"])
it(`retains ${variant} through editable ${target} rereads`, async () => {
  const sample = cases.find(c => c.target === target && c.variant === variant)!;
  const output = await convert(sample.rtf, target, "file"), files = new Map([[`/input.${target}`, output]]);
  for (const other of [target === "docx" ? "odt" : "docx", "pdf"]) {
    const result = await runSofficeCli(["--convert-to", other, `/input.${target}`], files);
    assert.equal(result.exitCode, 0, result.stderr);
    if (other === "pdf") {
      const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
      const expected = sample.glyphs.filter(g => g.c.trim());
      assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
      // Compare separator advances in ems: paragraph origins and inherited label sizes
      // have separate owners. Editable layout rounds to twips; direct PDF uses exact positions above.
      if (variant !== "tab") for (const body of ["F", "S"]) {
        const index = expected.findIndex(g => g.c === body);
        const marker = body === "F" ? 0 : expected.findIndex(g => g.c === "1");
        assert.ok(Math.abs((glyphs[index]!.matrix[4] - glyphs[marker]!.matrix[4]) / glyphs[marker]!.fontSize - (expected[index]!.x - expected[marker]!.x) / (target === "docx" ? 11 : 12)) < 0.006, `${target}/${variant}/${body}: ${glyphs[index]!.matrix[4] - glyphs[marker]!.matrix[4]} vs ${expected[index]!.x - expected[marker]!.x}`);
      }
    }
    else checkEditable(files.get(`/input.${other}`)!, {...sample, target: other, separator: variant === "tab" && other === "odt" ? "listtab" : variant});
  }
  assert.deepEqual(files.get(`/input.${target}`), output);
  if (target === "docx") {
    const tab = cases.find(c => c.target === target && c.variant === "tab")!;
    assert.deepEqual(readZipArchiveEntries(output).get("word/document.xml"), readZipArchiveEntries(await convert(tab.rtf, target, "file")).get("word/document.xml"));
  }
});

for (const control of ["", String.raw`\levelfollow0`, String.raw`\levelfollow1\levelfollow0`])
it(`defaults and resets the list separator to tab: ${control}`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "tab")!;
  checkPdf(await convert(sample.rtf.replace(String.raw`\levelfollow0`, control), "pdf", "sync"), sample);
});

it("keeps the separator local to each bounded list-level record", async () => {
  const source = String.raw`{\rtf1{\*\listtable{\list{\listlevel\levelnfc0\levelfollow1\b}{\listlevel\levelnfc0\levelfollow2\b0}{\listlevel\levelnfc0}\listid1}}{\*\listoverridetable{\listoverride\listid1\ls1}}\pard\ls1\ilvl0 Parent\par\pard\ls1\ilvl1 Child\par\pard\ls1\ilvl2 Grandchild\par\pard\ls1\ilvl0 Parent\par\pard AFTER\par}`;
  const output = await convert(source, "docx", "file");
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/numbering.xml"))))];
  assert.deepEqual(nodes.filter(n => n.name === "w:suff").map(n => attr(n, "w:val")), ["space", "nothing", "tab"]);
  assert.deepEqual(nodes.filter(n => n.name === "w:lvl").map(n => [...elements(n)].find(c => c.name === "w:b")).map(n => n ? attr(n, "w:val") ?? "1" : undefined), ["1", "0", undefined]);
  assert.equal(decode(await convert(source, "txt", "sync")), "    1. Parent\n        1.Child\n            1. Grandchild\n    2. Parent\nAFTER\n");
});
