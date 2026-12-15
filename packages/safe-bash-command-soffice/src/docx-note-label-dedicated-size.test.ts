import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
const style = (id: string, name: string, properties = "", base = "", type = "character") =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", label = "", paragraph = "", body = "", placeholder = true) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font("Arial")}<w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr>${placeholder ? `<w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r>` : ""}<w:r><w:rPr>${body}</w:rPr><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, encode(value)])));
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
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
    return PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded Matbee LibreOffice WASM 2.7.2 label sizes: unbound dedicated
// 8/18pt styles match their bound controls; ordinary note text stays independent.
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated label size precedence (${route})`, async t => {
    const size = (points: number) => `<w:sz w:val="${points * 2}"/>`;
    const paragraph = style("Note", "Note", size(18), "", "paragraph"), selected = '<w:pStyle w:val="Note"/>';
    const small = style("ParitySize", `${kind} reference`, size(8));
    const large = style("ParitySize", `${kind} reference`, size(18));
    const binding = '<w:rStyle w:val="ParitySize"/>';
    for (const [name, definitions, label, paragraphStyle, body, expected, bodySize, placeholder] of [
      ["plain", "", "", "", "", 11, 11, true],
      ["paragraph fallback", paragraph, "", selected, "", 18, 18, true],
      ["unbound 8pt", small, "", "", "", 8, 11, true],
      ["bound 8pt", small, binding, "", "", 8, 11, true],
      ["unbound 18pt", large, "", "", "", 18, 11, true],
      ["bound 18pt", large, binding, "", "", 18, 11, true],
      ["ordinary 8pt text", large, "", "", size(8), 18, 8, true],
      ["unrecognized name", style("ParitySize", "Custom reference", size(18)), "", "", "", 11, 11, true],
      ["built-in ID only", style(kind === "footnote" ? "FootnoteReference" : "EndnoteReference", "Custom", size(18)), "", "", "", 11, 11, true],
      ["wrong kind", style("ParitySize", kind === "footnote" ? "endnote reference" : "footnote reference", size(18)), "", "", "", 11, 11, true],
      ["paragraph with dedicated name", style("ParitySize", `${kind} reference`, size(18), "", "paragraph"), "", "", "", 11, 11, true],
      ["dedicated over paragraph", paragraph + small, "", selected, "", 8, 18, true],
      ["missing dedicated size", paragraph + style("ParitySize", `${kind} reference`), "", selected, "", 18, 18, true],
      ["inherited dedicated size", style("Base", "Base", size(8)) + style("ParitySize", `${kind} reference`, "", "Base"), "", "", "", 8, 11, true],
      ["direct authored override", small, size(18), "", "", 18, 11, true],
      ["bound direct override", large, binding + size(8.5), "", "", 8.5, 11, true],
      ["missing placeholder", paragraph + small, "", selected, "", 8, 18, false]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, label, paragraphStyle, body, placeholder), route);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `Body${marker}${marker}NOTE`);
      assert.equal(glyphs.at(-5)!.fontSize, expected);
      assert.ok(glyphs.slice(-4).every(glyph => glyph.fontSize === bodySize), "ordinary note text size");
      assert.ok(glyphs.slice(0, 4).every(glyph => glyph.fontSize === 11), "ordinary body text size");
      assert.ok(glyphs.slice(-5).every(glyph => glyph.fontName === "LiberationSans" && glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0), "note family and color");
    });
  });
}
for (const route of ["async", "file"] as const) it(`dedicated label size through ${route}`, async () => {
  const pdf = await convert(fixture("footnote", style("ParitySize", "footnote reference", '<w:sz w:val="36"/>')), route);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.at(-5)!.fontSize, 18);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`dedicated label size preserves atomic output on ${failure}`, async () => {
  const input = fixture("footnote", style("ParitySize", "footnote reference", '<w:sz w:val="36"/>')), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel note size");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancel") controller.abort(reason);
  try {
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
