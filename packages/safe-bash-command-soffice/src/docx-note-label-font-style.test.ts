import assert from "node:assert/strict";
import { it } from "node:test";
import outlines from "./fixtures/docx-note-label-font-style.json" with {type: "json"};
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "", base = "", type = "character") =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", label = "", paragraph = "", body = "", defaults = "", placeholder = true) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr>${placeholder ? `<w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r>` : ""}<w:r><w:rPr>${body}</w:rPr><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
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

// LibreOffice WASM 24.8.8: generic placeholder formatting does not set label
// weight or posture. The canonical style NAME applies with or without an explicit binding.
// Recorded embedded label outlines are independent of subset IDs and geometry.
for (const [property, face] of [["b", "Bold"], ["i", "Italic"]] as const)
for (const kind of ["footnote", "endnote"] as const) {
  const on = `<w:${property}/>`, off = `<w:${property} w:val="0"/>`;
  const title = kind === "footnote" ? "Footnote Reference" : "Endnote Reference";
  const canonical = `${kind} reference`, builtInId = kind === "footnote" ? "FootnoteReference" : "EndnoteReference";
  for (const route of ["command", "sync"] as const) for (const [name, definitions, label, paragraph, body, defaults, labelActive, bodyActive] of [
    ...(property === "b" ? [
      ["Title Case", style("ArbitraryLabelId", title, on), "", "", "", "", true, false],
      ...[canonical.toUpperCase(), `${kind} Reference`, builtInId, `${canonical} Custom`, `Custom ${canonical}`, `${canonical} `].map(name =>
        [`unrecognized ${JSON.stringify(name)}`, style("ArbitraryLabelId", name, on), "", "", "", "", false, false] as const)
    ] as const : []),
    ["plain", "", "", "", "", "", false, false],
    ["paragraph", style("Note", "Note", on, "", "paragraph"), "", '<w:pStyle w:val="Note"/>', "", "", false, true],
    ["direct placeholder", "", on, "", "", "", false, false],
    ["custom character", style("Custom", "Custom", on), '<w:rStyle w:val="Custom"/>', "", "", "", false, false],
    ["built-in ID only", style(builtInId, builtInId, on), `<w:rStyle w:val="${builtInId}"/>`, "", "", "", false, false],
    ["ordinary text", "", "", "", on, "", false, true],
    ["document defaults", "", "", "", "", on, false, true],
    ["recognized bound", style("Dedicated", canonical, on), '<w:rStyle w:val="Dedicated"/>', "", "", "", true, false],
    ["recognized unbound", style("Dedicated", canonical, on), "", "", "", "", true, false],
    ["recognized inherited", style("Dedicated", canonical, "", "Base") + style("Base", "Base", on), "", "", "", "", true, false],
    ["recognized reset", style("Dedicated", canonical, off, "Base") + style("Base", "Base", on), on, "", "", "", false, false],
    ["placeholder reset", style("Dedicated", canonical, on), '<w:rStyle w:val="Dedicated"/>' + off, "", "", "", true, false],
    ["paragraph name is not character style", style("Dedicated", canonical, on, "", "paragraph"), "", "", "", "", false, false],
    ["other note kind", style("Dedicated", kind === "footnote" ? "endnote reference" : "footnote reference", on), "", "", "", "", false, false]
  ] as const) it(`${kind} label ${property}: ${name} (${route})`, async () => {
    const pdf = await convert(fixture(kind, definitions, label, paragraph, body, defaults), route);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const marker = kind === "footnote" ? "1" : "i", text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, `Body${marker}${marker}NOTE`);
    const note = glyphs.slice(text.indexOf(`${marker}NOTE`));
    assert.equal(note[0]!.fontName, labelActive ? `LiberationSans-${face}` : "LiberationSans");
    assert.ok(note.slice(1).every(g => g.fontName === (bodyActive ? `LiberationSans-${face}` : "LiberationSans")));
    assert.ok(note.every(g => g.fontSize === 11));
    const resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
    const fonts = resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined);
    const font = [...fonts.values()].find(font => font.baseFont === note[0]!.fontName)!;
    assert.ok(font.embeddedTrueType);
    const expected = outlines[`${kind}:${labelActive ? `LiberationSans-${face}` as const : "LiberationSans"}`];
    const gid = font.cidToGid?.[note[0]!.charCode] ?? (font.isTwoByteCid ? note[0]!.charCode : font.embeddedTrueType.getGlyphId(marker.codePointAt(0)!));
    assert.equal(font.embeddedTrueType.unitsPerEm, expected.unitsPerEm);
    assert.deepEqual(font.embeddedTrueType.getGlyphOutlineByGid(gid), expected.outline, "exact embedded WASM label outline");
  });
  for (const route of ["command", "sync"] as const) it(`${kind} ignores generic label ${property} without changing other glyphs or geometry (${route})`, async () => {
    const plain = await convert(fixture(kind), route);
    const generic = await convert(fixture(kind, "", on), route);
    assert.deepEqual(generic.getPage(0).evaluateDisplayList(), plain.getPage(0).evaluateDisplayList());
    const definitions = style("Dedicated", canonical, on);
    const unbound = await convert(fixture(kind, definitions), route);
    const bound = await convert(fixture(kind, definitions, '<w:rStyle w:val="Dedicated"/>' + off), route);
    assert.deepEqual(bound.getPage(0).evaluateDisplayList(), unbound.getPage(0).evaluateDisplayList());
  });
  if (property === "b") for (const route of ["command", "sync"] as const)
  for (const binding of ["unbound", "bound", "absent"] as const) it(`${kind} Title Case alias preserves canonical output with ${binding} placeholder (${route})`, async () => {
    const label = binding === "bound" ? '<w:rStyle w:val="DifferentId"/>' : "";
    const canonicalPdf = await convert(fixture(kind, style("DifferentId", canonical, on), label, "", "", "", binding !== "absent"), route);
    const titlePdf = await convert(fixture(kind, style("DifferentId", title, on), label, "", "", "", binding !== "absent"), route);
    assert.deepEqual(titlePdf.getPage(0).evaluateDisplayList(), canonicalPdf.getPage(0).evaluateDisplayList());
    assert.equal(titlePdf.getPage(0).evaluateDisplayList().glyphs.at(-5)!.fontName, "LiberationSans-Bold");
  });
  for (const route of ["async", "file"] as const) it(`${kind} dedicated label ${property} through ${route}`, async () => {
    const pdf = await convert(fixture(kind, style("Dedicated", title, on)), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.at(-5)!.fontName, `LiberationSans-${face}`);
    assert.ok(glyphs.slice(-4).every(g => g.fontName === "LiberationSans"));
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`note label italic preserves source, sentinel and cleanup on ${failure}`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", "<w:i/>")), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel note label italic");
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
