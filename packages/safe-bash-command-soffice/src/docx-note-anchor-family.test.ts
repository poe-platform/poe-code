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
function fixture(kind: "footnote" | "endnote", definitions = "", anchor = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr>${anchor}</w:rPr><w:t>BEFORE</w:t><w:${kind}Reference w:id="1"/><w:t>AFTER</w:t></w:r></w:p></w:body></w:document>`,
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

const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;

// Recorded LibreOffice WASM 2.7.2: the dedicated anchor family wins over
// direct formatting, without requiring a character-style binding on the run.
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated anchor family precedence (${route})`, async t => {
    const mono = style("Dedicated", `${kind} reference`, font("Courier New"));
    const serif = style("Dedicated", `${kind} reference`, font("Times New Roman"));
    const binding = '<w:rStyle w:val="Dedicated"/>', direct = font("Times New Roman");
    for (const [name, definitions, anchor, expected, surrounding] of [
      ["plain", "", "", "LiberationSans", "LiberationSans"],
      ["unbound Courier", mono, "", "LiberationMono", "LiberationSans"],
      ["bound Courier", mono, binding, "LiberationMono", "LiberationMono"],
      ["unbound Times", serif, "", "LiberationSerif", "LiberationSans"],
      ["bound Times", serif, binding, "LiberationSerif", "LiberationSerif"],
      ["dedicated over direct", mono, direct, "LiberationMono", "LiberationSerif"],
      ["bound dedicated over direct", mono, binding + direct, "LiberationMono", "LiberationSerif"],
      ["missing style fallback", "", direct, "LiberationSerif", "LiberationSerif"],
      ["missing property fallback", style("Dedicated", `${kind} reference`), direct, "LiberationSerif", "LiberationSerif"],
      ["empty fonts fallback", style("Dedicated", `${kind} reference`, '<w:rFonts/>'), direct, "LiberationSerif", "LiberationSerif"],
      ["ID alone", style(kind === "footnote" ? "FootnoteReference" : "EndnoteReference", "Custom", font("Courier New")), "", "LiberationSans", "LiberationSans"],
      ["wrong kind", style("Dedicated", kind === "footnote" ? "endnote reference" : "footnote reference", font("Courier New")), "", "LiberationSans", "LiberationSans"],
      ["unrecognized name", style("Dedicated", "Custom reference", font("Courier New")), direct, "LiberationSerif", "LiberationSerif"],
      ["inherited property is not explicit", style("Base", "Base", font("Courier New")) + style("Dedicated", `${kind} reference`, "", "Base"), direct, "LiberationSerif", "LiberationSerif"]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, anchor), route);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, marker = kind === "footnote" ? "1" : "i";
      assert.equal(glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      const reference = glyphs[10]!;
      assert.equal(reference.fontName, expected);
      assert.equal(reference.fontSize, 7);
      assert.ok(reference.baselineY > glyphs[4]!.baselineY, "superscript rises above the surrounding text");
      assert.ok([...glyphs.slice(4, 10), ...glyphs.slice(11, 16)].every(g => g.fontName === surrounding && g.fontSize === 12), "neighboring text retains its run font");
      assert.ok([...glyphs.slice(0, 4), ...glyphs.slice(-4)].every(g => g.fontName === "LiberationSans" && g.fontSize === 12), "ordinary body and note text stay unchanged");
      assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    });
  });
}
for (const route of ["async", "file"] as const) it(`dedicated anchor family API parity (${route})`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", font("Courier New")), font("Times New Roman"));
  const actual = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  const expected = (await convert(input, "command")).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(actual, expected);
  assert.equal(actual[10]!.fontName, "LiberationMono");
});
