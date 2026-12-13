import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import origins from "./fixtures/docx-table-look/origins.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
const gray = [238, 238, 238], orange = [255, 204, 102], blue = [153, 204, 255];
// Exact inputs and compact glyph records from LibreOffice WASM 24.8.8.0
// (@matbee/libreoffice-converter 2.7.2). No reference process runs in tests.
for (const kind of ["firstRow", "firstCol", "bands", "lastRow"] as const)
for (const route of kind === "firstRow" ? ["command", "file", "async", "sync"] as const : ["command", "sync"] as const)
it(`uses one default table look for ${kind} (${route})`, async () => {
  let control: Awaited<ReturnType<typeof convert>> | undefined;
  for (const mode of ["disabled", "default", "absent", "empty"]) {
    const label = `${kind}/${mode}`;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-look/${kind}-${mode}.docx`, import.meta.url)));
    const page = await convert(input, route);
    control ??= page;
    assert.deepEqual(page.glyphs, control.glyphs, `${label}: unchanged glyph layout`);
    assert.equal(page.glyphs.length, origins[kind].length);
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y, size] = origins[kind][index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontSize, size);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.10001, `${label}: reference x`);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.001, `${label}: reference y`);
    });
    const columns = kind === "firstRow" || kind === "bands" ? 2 : 3;
    assert.equal(page.paths.filter(path => path.fillColor).length, columns * 4, "one background per cell");
    for (let row = 0; row < 4; row++) for (let column = 0; column < columns; column++) {
      const x = 90 + (column + 0.5) * 240 / columns, y = 792 - (95 + row * 30);
      const path = page.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && x > segment.x && x < segment.x + segment.width && y > segment.y && y < segment.y + segment.height)).at(-1);
      const expected = mode === "disabled" ? gray : kind === "firstRow" && row === 0 || kind === "firstCol" && column === 0 ? orange
        : kind === "bands" && row > 0 ? row % 2 ? orange : blue : gray;
      assert.deepEqual(path?.fillColor && Object.values(path.fillColor).map(n => Math.round(n * 255)), expected, `${label}: row ${row}, column ${column}`);
    }
  }
});

function authored(look: string, inherited = "", derived = "", second = false) {
  const table = (look: string) => `<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/>${look}</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(() => '<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>').join("")}</w:tbl>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table(look)}${second ? table('<w:tblLook w:val="0600"/>') + table("") : ""}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Base"><w:tblPr>${inherited}</w:tblPr><w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="FFCC66"/></w:tcPr></w:tblStylePr><w:tblStylePr w:type="firstCol"><w:tcPr><w:shd w:fill="99CCFF"/></w:tcPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/><w:tblPr>${derived}</w:tblPr></w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
it(`preserves inherited masks, explicit flags and table isolation (${route})`, async () => {
  const defaults = [orange, orange, blue, gray], disabled = [gray, gray, gray, gray];
  const scenarios = [
    {look: "", colors: defaults},
    {look: '<w:tblLook/>', colors: defaults},
    {look: "", inherited: '<w:tblLook w:val="0600"/>', colors: disabled},
    {look: "", inherited: '<w:tblLook w:firstRow="false" w:firstColumn="off"/>', colors: disabled},
    {look: "", inherited: '<w:tblLook w:val="0600"/>', derived: '<w:tblLook w:val="04A0"/>', colors: defaults},
    {look: '<w:tblLook w:val="04A0" w:firstRow="0" w:firstColumn="false"/>', colors: disabled},
    {look: '<w:tblLook w:val="0600" w:firstRow="on" w:firstColumn="true"/>', colors: defaults},
    {look: '<w:tblLook w:firstRow="off"/>', colors: [blue, gray, blue, gray]},
    {look: '<w:tblLook w:firstColumn="0"/>', colors: [orange, orange, gray, gray]},
    {look: '<w:tblLook w:val="0600"/>', inherited: '<w:tblLook w:val="04A0"/>', colors: disabled}
  ];
  for (const scenario of scenarios) {
    const page = await convert(authored(scenario.look, scenario.inherited, scenario.derived), route);
    assert.deepEqual(page.paths.filter(path => path.fillColor).map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255))), scenario.colors, JSON.stringify(scenario));
  }
  const page = await convert(authored("", "", "", true), route);
  assert.deepEqual(page.paths.filter(path => path.fillColor).map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255))), [...defaults, ...disabled, ...defaults]);
});
