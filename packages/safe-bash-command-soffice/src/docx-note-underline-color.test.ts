import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(kind: "footnote" | "endnote", colored = true, wrapped = false) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const underline = (color: string) => `<w:u w:val="single"${colored ? ` w:color="${color}"` : ""}/>`;
  const text = wrapped ? run("HH HH ".repeat(16), underline("0000FF")) + `<w:r><w:rPr>${underline("00FF00")}</w:rPr><w:tab/></w:r>` + run("Z", underline("FF0000"))
    : run("A") + run("B", '<w:rStyle w:val="Child"/>') + run("C", underline("00FF00"))
      + run("D", '<w:u w:val="single" w:color="auto"/>') + run("E", '<w:u w:val="none"/>') + run("F", '<w:u w:val="single"/>')
      + run("G", underline("000000") + '<w:color w:val="FF0000"/>') + run("H");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p>${run("Body", underline("0000FF") + '<w:color w:val="FF0000"/>')}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr><w:pStyle w:val="Note"/></w:pPr><w:r><w:${kind}Ref/></w:r>${text}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="20"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${underline("FF0000")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Note"><w:basedOn w:val="Base"/></w:style><w:style w:type="character" w:styleId="Blue"><w:name w:val="Blue"/><w:rPr>${underline("0000FF")}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Blue"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
async function convert(input: Uint8Array, route: Route, failure?: "input" | "output" | "cancel" | "storage" | "publication") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const controller = new AbortController();
    const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0;
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage") throw new Error("Storage limit exceeded");
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384, "bounded publication");
        if (failure === "publication") controller.abort();
        yield bytes;
      }
    })(), options);
    if (failure === "cancel") controller.abort();
    let stderr = "";
    const options = {signal: controller.signal, limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const execute = () => route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? runSofficeCli(args, files, "/", options)
      : route === "file" ? runSofficeFileCli(args, {...options, filesystem: fs})
      : createSofficeCommand({limits: options.limits}).execute({...options, fs, cwd: "/", command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure) {
      await assert.rejects(async () => execute(), failure === "cancel" || failure === "publication" ? {name: "AbortError"} : failure === "storage" ? {message: "Storage limit exceeded"} : {message: failure === "input" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
      fs.read = read;
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual(files.get("/input.pdf"), previous);
    } else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    }
    fs.read = read;
    assert.equal(closed, created, "all scratch handles close");
    if (input.length > 8 * 1024 * 1024) assert.ok(created > 0 && writes > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) return undefined;
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const red = {r: 1, g: 0, b: 0}, blue = {r: 0, g: 0, b: 1}, green = {r: 0, g: 1, b: 0}, black = {r: 0, g: 0, b: 0};
for (const kind of ["footnote", "endnote"] as const) {
  // Both renderers cover wrapping and resets; each adapter keeps a representative note.
  for (const [route, wrapped] of [
    ["command", false], ["command", true], ["sync", false], ["sync", true],
    [kind === "footnote" ? "file" : "async", kind === "endnote"]
  ] as const) {
    it(`${kind} preserves independent underline RGB, inheritance and resets (wrapped=${wrapped}, ${route})`, async () => {
      const page = (await convert(fixture(kind, true, wrapped), route))!;
      const control = (await convert(fixture(kind, false, wrapped), route))!;
      const glyphLayout = (glyphs: typeof page.glyphs) => glyphs.map(({unicode, matrix, advanceWidth, fontName, fontSize, color}) => ({unicode, matrix: matrix.map(n => Math.round(n * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontName, fontSize, color}));
      assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs), "underline color must not change glyph paint, metrics or layout");
      const text = page.glyphs.map(g => g.unicode).join("");
      const noteStart = text.indexOf(wrapped ? "HH" : "A");
      assert.ok(noteStart > 0, text);
      if (wrapped) assert.ok(new Set(page.glyphs.slice(noteStart).filter(g => g.unicode === "H").map(g => g.baselineY)).size > 1, "repeated note text wraps");
      for (const [index, glyph] of page.glyphs.entries()) {
        if (index >= 4 && index < noteStart || !glyph.unicode.trim()) continue;
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = page.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
            && start.y === end.y && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
        });
        // The explicit direct <w:u w:val="single"/> on F replaces the paragraph underline item.
        const expected = index < 4 ? blue : wrapped ? glyph.unicode === "Z" ? red : blue
          : ({A: red, B: blue, C: green, D: {r: 1, g: 1, b: 1}, E: undefined, F: black, G: black, H: red} as const)[glyph.unicode as "A"];
        assert.equal(strokes.length, expected ? 1 : 0, `underline coverage: ${glyph.unicode}`);
        if (expected) assert.deepEqual(strokes[0]!.strokeColor, expected, `underline paint: ${glyph.unicode}`);
        assert.deepEqual(glyph.color, index < 4 || glyph.unicode === "G" ? red : black);
      }
      // Color changes can split an adjacent underline into runs; horizontal coverage and vertical metrics stay fixed.
      for (const path of page.paths.filter(p => p.strokeColor)) {
        const [start, end] = path.segments;
        if (start?.kind !== "move" || end?.kind !== "line" || start.y !== end.y) continue;
        const middle = (start.x + end.x) / 2;
        assert.ok(control.paths.some(p => {
          const [left, right] = p.segments;
          return Math.abs(p.strokeWidth - path.strokeWidth) < 0.001 && left?.kind === "move" && right?.kind === "line"
            && Math.abs(left.y - start.y) < 0.001 && left.x <= middle && right.x >= middle;
        }), "underline geometry matches the default-color control");
      }
      if (wrapped) {
        const tab = page.paths.filter(p => p.strokeColor?.g === 1);
        assert.equal(tab.length, 1, "tab keeps its own underline color");
        assert.deepEqual(tab[0]!.strokeColor, green);
      }
    });
  }
  for (const route of ["command", "file"] as const) for (const failure of (["input", "output", "cancel", "storage", "publication"] as const).filter(failure => failure !== "storage" || route === (kind === "footnote" ? "command" : "file")))
    it(`${kind} colored underline preserves source and atomic output on ${failure} (${route})`, async () => {
      const input = fixture(kind);
      await convert(failure === "storage" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "padding.bin": new Uint8Array(9 * 1024 * 1024)}) : input, route, failure);
    });
  if (kind === "footnote") it(`${kind} colored underline spills and releases bounded scratch storage`, async () => {
    await convert(createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(fixture(kind))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), "command");
  });
  it(`${kind} colored underline preserves map output on cancellation`, async () => { await convert(fixture(kind), "async", "cancel"); });
}
