import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-link-defaults/${name}.docx`, import.meta.url)));
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function convert(input: Uint8Array, route: "command" | "async" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/source.docx", input]]);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/source.docx", "/source.pdf"]);
    const pdf = PdfDocument.load(route === "async" ? files.get("/source.pdf")! : await readFuseFile(fs, "/source.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

function appearance(display: Awaited<ReturnType<typeof convert>>, label: string, color: number, underline: number) {
  const text = display.glyphs.map(glyph => glyph.unicode).join(""), start = text.indexOf(label);
  assert.ok(start >= 0, label);
  for (const glyph of display.glyphs.slice(start, start + label.length)) {
    assert.ok(Math.abs(glyph.color.r - (color >> 16) / 255) < 0.000001
      && Math.abs(glyph.color.g - (color >> 8 & 255) / 255) < 0.000001
      && Math.abs(glyph.color.b - (color & 255) / 255) < 0.000001, `color of ${label}: ${glyph.unicode}`);
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = display.paths.filter(path => {
      const [from, to] = path.segments;
      return from?.kind === "move" && to?.kind === "line" && from.x < middle && to.x > middle
        && from.y === to.y && from.y < glyph.baselineY && from.y > glyph.baselineY - 3;
    });
    assert.equal(strokes.length, underline, `underline of ${label}: ${glyph.unicode}`);
    for (const stroke of strokes) assert.deepEqual(stroke.strokeColor, glyph.color);
  }
}

// Recorded LibreOffice WASM 2.7.2 direct PDFs: defaults paint navy/single;
// authored black/none and the ordinary body-link control stay plain.
for (const kind of ["footnote", "endnote", "body"])
for (const mode of kind === "body" ? ["default"] : ["default", "black-none", "blue-single"])
it(`paints ${kind} PDF hyperlink defaults and explicit resets: ${mode}`, async () => {
  const display = await convert(fixture(kind === "body" ? "body" : `${kind}-${mode}`));
  const plain = kind === "body" || mode === "black-none";
  appearance(display, "Open reference", plain ? 0 : 0x80, plain ? 0 : 1);
  if (kind !== "body") {
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body afterDestination text1 Note before Open reference Note after");
    appearance(display, "1 Note before ", 0, 0);
    appearance(display, " Note after", 0, 0);
  }
  assert.deepEqual(display.annotations.filter(link => link.uri && !link.uri.startsWith("#")).map(link => link.uri), ["https://example.com/reference"]);
});

for (const [kind, route] of [["footnote", "file"], ["endnote", "async"]] as const)
it(`matches explicitly navy/single ${kind} paint and geometry through ${route}`, async () => {
  const actual = await convert(fixture(`${kind}-default`), route);
  const control = await convert(fixture(`${kind}-blue-single`));
  const glyphs = (display: typeof actual) => display.glyphs.map(({unicode, matrix, advanceWidth, fontName, fontSize, color}) => ({unicode, matrix, advanceWidth, fontName, fontSize, color}));
  assert.deepEqual(glyphs(actual), glyphs(control));
  assert.deepEqual(actual.paths, control.paths);
  assert.deepEqual(actual.annotations, control.annotations);
});

for (const kind of ["footnote", "endnote"]) it(`keeps ${kind} PDF hyperlink defaults below character styles and direct overrides`, async () => {
  const runs = [
    ["Default", "", 0x80, 1],
    ["Color", '<w:color w:val="000000"/>', 0, 1],
    ["Underline", '<w:u w:val="none"/>', 0x80, 0],
    ["Style", '<w:rStyle w:val="PlainChild"/>', 0, 0],
    ["Direct", '<w:rStyle w:val="PlainChild"/><w:color w:val="123456"/><w:u w:val="double"/>', 0x123456, 2]
  ] as const;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="character" w:styleId="Plain"><w:name w:val="Plain"/><w:rPr><w:color w:val="000000"/><w:u w:val="none"/></w:rPr></w:style><w:style w:type="character" w:styleId="PlainChild"><w:name w:val="Plain Child"/><w:basedOn w:val="Plain"/></w:style></w:styles>',
    [`word/_rels/${kind}s.xml.rels`]: '<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/reference" TargetMode="External"/></Relationships>',
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>Before</w:t></w:r><w:hyperlink r:id="link">${runs.map(([label, properties]) => `<w:r><w:rPr>${properties}</w:rPr><w:t>${label}</w:t></w:r>`).join("")}</w:hyperlink><w:r><w:t>After</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const display = await convert(input);
  for (const [label, , color, underline] of runs) appearance(display, label, color, underline);
  appearance(display, "Before", 0, 0);
  appearance(display, "After", 0, 0);
});
