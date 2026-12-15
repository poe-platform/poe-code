import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "", base = "") =>
  `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", anchor = "", before = "BEFORE") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr>${anchor}</w:rPr><w:t>${before}</w:t><w:${kind}Reference w:id="1"/><w:t>AFTER</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, encode(value)])));
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file" = "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
  fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    const retained = route === "command" || route === "file";
    assert.deepEqual(input, original);
    assert.deepEqual(retained ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    return pdf;
  } finally { await fs.destroy(); }
}

const size = (points: number) => `<w:sz w:val="${points * 2}"/>`;

// Recorded Matbee LibreOffice WASM 2.7.2: source 8/18pt anchors paint at
// 4.6/10.4pt. Dedicated size wins before superscript and full-font line metrics.
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated anchor size precedence (${route})`, async t => {
    const small = style("Dedicated", `${kind} reference`, size(8));
    const large = style("Dedicated", `${kind} reference`, size(18));
    const binding = '<w:rStyle w:val="Dedicated"/>', direct = size(8);
    for (const [name, definitions, anchor, expected, surrounding] of [
      ["plain", "", "", 7, 12],
      ["unbound 8pt", small, "", 4.6, 12],
      ["bound 8pt", small, binding, 4.6, 8],
      ["unbound 18pt", large, "", 10.4, 12],
      ["bound 18pt", large, binding, 10.4, 18],
      ["dedicated over direct", large, direct, 10.4, 8],
      ["bound dedicated over direct", large, binding + direct, 10.4, 8],
      ["missing style fallback", "", direct, 4.6, 8],
      ["missing property fallback", style("Dedicated", `${kind} reference`), direct, 4.6, 8],
      ["ID alone", style(kind === "footnote" ? "FootnoteReference" : "EndnoteReference", "Custom", size(18)), "", 7, 12],
      ["wrong kind", style("Dedicated", kind === "footnote" ? "endnote reference" : "footnote reference", size(18)), "", 7, 12],
      ["unrecognized name", style("Dedicated", "Custom reference", size(18)), direct, 4.6, 8],
      ["inherited property is not explicit", style("Base", "Base", size(18)) + style("Dedicated", `${kind} reference`, "", "Base"), direct, 4.6, 8]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, anchor), route);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, marker = kind === "footnote" ? "1" : "i";
      assert.equal(glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      const reference = glyphs[10]!;
      assert.equal(reference.fontSize, expected);
      assert.ok(Math.abs(792 - glyphs[0]!.baselineY - (expected === 10.4 ? 88.9 : 83.25)) < 0.08, "full source font sets body baseline");
      assert.ok(Math.abs(792 - reference.baselineY - (expected === 10.4 ? 81.75 : expected === 4.6 ? 80.15 : 78.5)) < 0.08, "superscript baseline matches recorded WASM metrics");
      assert.ok(reference.baselineY > glyphs[4]!.baselineY, "superscript rises above the surrounding text");
      assert.ok([...glyphs.slice(4, 10), ...glyphs.slice(11, 16)].every(g => g.fontSize === surrounding), "neighboring text retains its run size");
      assert.ok([...glyphs.slice(0, 4), ...glyphs.slice(-4)].every(g => g.fontSize === 12), "ordinary body and note text stay unchanged");
      assert.ok(glyphs.every(g => g.fontName === "LiberationSans" && g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    });
  });
}
for (const route of ["async", "file"] as const) it(`dedicated anchor size API parity (${route})`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", size(18)), size(8));
  const actual = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  const expected = (await convert(input, "command")).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(actual, expected);
  assert.equal(actual[10]!.fontSize, 10.4);
});

for (const route of ["command", "sync"] as const) it(`anchor size does not leak to following text in the same run (${route})`, async () => {
  const glyphs = (await convert(fixture("footnote", style("Dedicated", "footnote reference", size(18)), "", ""), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs[4]!.fontSize, 10.4);
  assert.ok(glyphs.slice(5, 10).every(g => g.fontSize === 12));
});
