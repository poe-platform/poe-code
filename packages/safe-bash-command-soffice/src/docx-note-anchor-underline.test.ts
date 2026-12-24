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
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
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

// Recorded LibreOffice WASM 2.7.2 anchor selection: explicit canonical style
// properties override run formatting; style existence alone does not reset it.
for (const kind of ["footnote", "endnote"] as const) {
  const canonical = `${kind} reference`, builtInId = kind === "footnote" ? "FootnoteReference" : "EndnoteReference";
  const single = '<w:u w:val="single"/>', none = '<w:u w:val="none"/>', binding = '<w:rStyle w:val="Dedicated"/>';
  const cases = [
    ["no style direct", "", single, "single"],
    ["absent property direct", style("Dedicated", canonical), single, "single"],
    ["absent property plain", style("Dedicated", canonical), "", "none"],
    ["ID alone", style(builtInId, builtInId, single), "", "none"],
    ["unrecognized name", style("Dedicated", "Custom reference", single), "", "none"],
    ["single overrides direct none", style("Dedicated", canonical, single), none, "single"],
    ["bound single overrides direct none", style("Dedicated", canonical, single), binding + none, "single"],
    ["none overrides direct single", style("Dedicated", canonical, none), single, "none"],
    ["reset overrides direct single", style("Dedicated", canonical, none, "Base") + style("Base", "Base", single), single, "none"]
  ];
  for (const variant of ["single", "double", "dotted", "none"]) for (const bound of [false, true])
    cases.push([`${variant} ${bound ? "bound" : "unbound"}`, style("Dedicated", canonical, `<w:u w:val="${variant}"/>`), bound ? binding : "", variant]);
  for (const route of ["command", "sync"] as const) {
    for (const [name, definitions, anchor, variant] of cases) it(`${kind} anchor underline: ${name} (${route})`, async () => {
      const page = (await convert(fixture(kind, definitions, anchor), route)).getPage(0).evaluateDisplayList();
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(page.glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      const number = page.glyphs[10]!;
      assert.equal(number.fontName, "LiberationSans");
      const decorations = page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && Math.abs(start.x - number.matrix[4]) < 0.2 && end.x > number.matrix[4] && Math.abs(start.y - number.baselineY) < 3;
      });
      assert.equal(decorations.length, variant === "none" ? 0 : variant === "double" ? 2 : 1);
      for (const path of decorations) assert.deepEqual(path.dashArray ?? [], variant === "dotted" ? [path.strokeWidth] : []);
      if (!anchor!.includes("rStyle")) {
        const controlDefinitions = definitions!.replaceAll('<w:u w:val="single"/>', '').replaceAll('<w:u w:val="double"/>', '').replaceAll('<w:u w:val="dotted"/>', '').replaceAll('<w:u w:val="none"/>', '');
        const control = (await convert(fixture(kind, controlDefinitions, anchor), route)).getPage(0).evaluateDisplayList();
        assert.deepEqual(page.glyphs, control.glyphs, "underline selection preserves every glyph, font and position");
        const outsideAnchor = (paths: typeof page.paths) => paths.filter(path => {
          const start = path.segments[0];
          return start?.kind === "move" && Math.abs(start.y - page.glyphs[4]!.baselineY) < 3
            && Math.abs(start.x - number.matrix[4]) >= 0.2;
        });
        assert.deepEqual(outsideAnchor(page.paths).map(path => [path.strokeWidth, path.strokeColor, path.dashArray]), outsideAnchor(control.paths).map(path => [path.strokeWidth, path.strokeColor, path.dashArray]), "neighboring text in the same run keeps its formatting");
      }
    });
  }
  for (const route of ["async", "file"] as const) it(`${kind} anchor underline API parity (${route})`, async () => {
    const input = fixture(kind, style("Dedicated", canonical, '<w:u w:val="double"/>'), none);
    const page = (await convert(input, route)).getPage(0).evaluateDisplayList();
    const control = (await convert(input, "command")).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(({unicode, fontName, fontSize}) => [unicode, fontName, fontSize]), control.glyphs.map(({unicode, fontName, fontSize}) => [unicode, fontName, fontSize]));
    page.glyphs.forEach((glyph, i) => glyph.matrix.forEach((value, j) => assert.ok(Math.abs(value - control.glyphs[i]!.matrix[j]!) < 1e-9)));
    assert.deepEqual(page.paths.map(path => [path.strokeWidth, path.strokeColor, path.dashArray]), control.paths.map(path => [path.strokeWidth, path.strokeColor, path.dashArray]));
  });
}
