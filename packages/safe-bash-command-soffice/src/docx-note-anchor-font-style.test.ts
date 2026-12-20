import assert from "node:assert/strict";
import { it } from "node:test";
import outlines from "./fixtures/docx-note-label-font-style.json" with {type: "json"};
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "") =>
  `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${name}"/><w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", anchor = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr>${anchor}</w:rPr><w:t>BEFORE</w:t><w:${kind}Reference w:id="1"/><w:t>AFTER</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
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

for (const [property, posture, faceName] of [["b", "bold", "LiberationSans-Bold"], ["i", "italic", "LiberationSans-Italic"]] as const) {
const on = `<w:${property}/>`, off = `<w:${property} w:val="0"/>`;
// Recorded LibreOffice WASM 2.7.2: explicit dedicated bold/italic replaces direct
// anchor posture; an absent property preserves it. Style recognition uses NAME.
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated anchor ${posture} precedence (${route})`, async t => {
    const id = kind === "footnote" ? "FootnoteReference" : "EndnoteReference", name = `${kind} reference`;
    for (const [state, definitions, anchor, expected, surrounding, label] of [
      ["plain", "", "", false, false, false],
      [`${posture} unbound`, style(id, name, on), "", true, false, true],
      ["custom ID", style("Dedicated", name, on), "", true, false, true],
      [`${posture} overrides direct off`, style(id, name, on), off, true, false, true],
      [`off overrides direct ${posture}`, style(id, name, off), on, false, true, false],
      [`${posture} bound`, style(id, name, on), `<w:rStyle w:val="${id}"/>`, true, true, true],
      [`absent property preserves direct ${posture}`, style(id, name), on, true, true, false],
      [`no style preserves direct ${posture}`, "", on, true, true, false],
      ["ID alone is not recognized", style(id, "Custom", on), "", false, false, false]
    ] as const) await t.test(state, async () => {
      const pdf = await convert(fixture(kind, definitions, anchor), route);
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs, marker = kind === "footnote" ? "1" : "i";
      assert.equal(glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      const reference = glyphs[10]!, face = expected ? faceName : "LiberationSans";
      assert.equal(reference.fontName, face);
      assert.equal(reference.fontSize, 6.4);
      assert.ok(reference.baselineY > glyphs[4]!.baselineY);
      assert.ok([...glyphs.slice(4, 10), ...glyphs.slice(11, 16)].every(g => g.fontName === (surrounding ? faceName : "LiberationSans")), "neighboring text retains its run posture");
      assert.equal(glyphs[16]!.fontName, label ? faceName : "LiberationSans", "generated label posture is unchanged");
      assert.ok([...glyphs.slice(0, 4), ...glyphs.slice(-4)].every(g => g.fontName === "LiberationSans"));
      assert.ok(glyphs.every((g, i) => (i === 10 || g.fontSize === 11) && g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
      const resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
      const fonts = resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined);
      const font = [...fonts.values()].find(font => font.baseFont === face)!;
      assert.ok(font.embeddedTrueType);
      const gid = font.cidToGid?.[reference.charCode] ?? (font.isTwoByteCid ? reference.charCode : font.embeddedTrueType.getGlyphId(marker.codePointAt(0)!));
      const recorded = outlines[`${kind}:${face}`];
      assert.equal(font.embeddedTrueType.unitsPerEm, recorded.unitsPerEm);
      assert.deepEqual(font.embeddedTrueType.getGlyphOutlineByGid(gid), recorded.outline, "exact recorded WASM marker outline");
      const width = font.embeddedTrueType.getAdvanceWidthUnits(gid) / font.embeddedTrueType.unitsPerEm;
      assert.ok(Math.abs(reference.advanceWidth - width * reference.fontSize) < 0.01, "anchor advance follows the selected face");
    });
  });
}
for (const route of ["async", "file"] as const) it(`dedicated anchor ${posture} API parity (${route})`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", on), off);
  const actual = (await convert(input, route)).getPage(0).evaluateDisplayList();
  const expected = (await convert(input, "command")).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual, expected);
  assert.equal(actual.glyphs[10]!.fontName, faceName);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`anchor ${posture} preserves source, sentinel and cleanup on ${failure}`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", on), off), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(`cancel note anchor ${posture}`);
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
}
