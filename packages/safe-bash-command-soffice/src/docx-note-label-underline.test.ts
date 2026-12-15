import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "", base = "", type = "character") =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", label = "", paragraph = "", body = "", defaults = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r><w:r><w:rPr>${body}</w:rPr><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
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

// Recorded converter 2.7.2 / LibreOffice WASM 24.8.8 label decorations at 11pt.
// Compare font-relative paths; existing note-origin differences are independent.
for (const kind of ["footnote", "endnote"] as const) {
  const canonical = `${kind} reference`, builtInId = kind === "footnote" ? "FootnoteReference" : "EndnoteReference";
  const single = '<w:u w:val="single"/>', none = '<w:u w:val="none"/>';
  const cases = [
    ["plain", "", "", "", "", "", "none"],
    ["paragraph", style("Note", "Note", single, "", "paragraph"), "", '<w:pStyle w:val="Note"/>', "", "", "none"],
    ["direct placeholder", "", single, "", "", "", "none"],
    ["custom character", style("Custom", "Custom", single), '<w:rStyle w:val="Custom"/>', "", "", "", "none"],
    ["built-in ID only", style(builtInId, builtInId, single), `<w:rStyle w:val="${builtInId}"/>`, "", "", "", "none"],
    ["ordinary text", "", "", "", single, "", "none"],
    ["document defaults", "", "", "", "", single, "none"],
    ["recognized inherited", style("Dedicated", canonical, "", "Base") + style("Base", "Base", single), "", "", "", "", "single"],
    ["recognized reset", style("Dedicated", canonical, none, "Base") + style("Base", "Base", single), single, "", "", "", "none"],
    ["placeholder reset", style("Dedicated", canonical, single), '<w:rStyle w:val="Dedicated"/>' + none, "", "", "", "single"],
    ["paragraph name", style("Dedicated", canonical, single, "", "paragraph"), "", "", "", "", "none"],
    ["other note kind", style("Dedicated", kind === "footnote" ? "endnote reference" : "footnote reference", single), "", "", "", "", "none"]
  ];
  for (const variant of ["single", "double", "dotted", "none"]) for (const bound of [false, true])
    cases.push([`recognized ${variant} ${bound ? "bound" : "unbound"}`, style("Dedicated", canonical, `<w:u w:val="${variant}"/>`), bound ? '<w:rStyle w:val="Dedicated"/>' : "", "", "", "", variant]);
  for (const route of ["command", "sync"] as const)
  for (const [name, definitions, label, paragraph, body, defaults, variant] of cases) it(`${kind} label underline: ${name} (${route})`, async () => {
    const pdf = await convert(fixture(kind, definitions, label, paragraph, body, defaults), route);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    const marker = kind === "footnote" ? "1" : "i";
    assert.equal(glyphs.map(g => g.unicode).join(""), `Body${marker}${marker}NOTE`);
    const number = glyphs.at(-5)!;
    assert.equal(number.fontSize, 11);
    assert.equal(number.fontName, "LiberationSans");
    const decorations = paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= number.matrix[4] && end.x <= glyphs.at(-4)!.matrix[4] && end.x > number.matrix[4] && Math.abs(start.y - number.baselineY) < 3;
    });
    assert.equal(decorations.length, variant === "none" ? 0 : variant === "double" ? 2 : 1);
    for (const [index, path] of decorations.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} vs ${expected}`);
      close(end.x - start.x, kind === "footnote" ? 6.1 : 2.4);
      close(number.baselineY - start.y, variant === "double" ? [0.8, 2.1][index]! : 1.2);
      close(path.strokeWidth, variant === "double" ? 0.4 : 0.6);
      assert.deepEqual(path.dashArray ?? [], variant === "dotted" ? [0.6] : []);
    }
    if (["paragraph", "ordinary text", "document defaults"].includes(name!)) {
      const bodyStart = glyphs.at(-4)!;
      assert.ok(paths.some(path => path.segments[1]?.kind === "line" && path.segments[1].x > bodyStart.matrix[4] && Math.abs(path.segments[1].y - bodyStart.baselineY) < 3), "ordinary note text keeps its underline");
    }
  });
  for (const route of ["command", "sync", "async", "file"] as const) it(`${kind} dedicated underline preserves glyphs and other paths (${route})`, async () => {
    const plain = (await convert(fixture(kind), route)).getPage(0).evaluateDisplayList();
    const underlined = (await convert(fixture(kind, style("Dedicated", canonical, single)), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(underlined.glyphs, plain.glyphs);
    assert.equal(underlined.paths.length, plain.paths.length + 1);
    assert.deepEqual(underlined.paths.filter(path => plain.paths.some(control => JSON.stringify(path) === JSON.stringify(control))), plain.paths);
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`note label underline preserves source, sentinel and cleanup on ${failure}`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", '<w:u w:val="double"/>')), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel note label underline");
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
