import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import origins from "./fixtures/docx-corner-fill/origins.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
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
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
for (const route of ["command", "file", "async", "sync"] as const)
for (const [corner, targetRow, targetColumn] of [["nwCell", 0, 0], ["neCell", 0, 2], ["swCell", 3, 0], ["seCell", 3, 2]] as const)
if (route === "command" || route === "sync" || corner === (route === "file" ? "nwCell" : "seCell"))
it(`paints only the enabled ${corner} intersection (${route})`, async () => {
  let glyphs: unknown;
  for (const kind of ["disabled", "rowOnly", "colOnly", "enabled", "override"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-corner-fill/table-corners-next-${corner}-${kind}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    glyphs ??= page.glyphs;
    assert.deepEqual(page.glyphs, glyphs);
    assert.equal(page.glyphs.length, origins.length);
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y] = origins[index]!;
      assert.equal(glyph.unicode, text);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.2);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.2);
    });
    for (let row = 0; row < 4; row++) for (let column = 0; column < 3; column++) {
      const x = 160 + column * 80, y = 792 - (95 + row * 30);
      const path = page.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && x > segment.x && x < segment.x + segment.width && y > segment.y && y < segment.y + segment.height)).at(-1);
      assert.deepEqual(path?.segments, [{kind: "rect", x: 90 + column * 80, y: 690 - row * 30, width: 80, height: 30}]);
      const selected = row === targetRow && column === targetColumn;
      const expected = selected && kind === "override" ? [255, 255, 255] : selected && kind === "enabled" ? [255, 204, 102] : [238, 238, 238];
      assert.deepEqual(path?.fillColor && Object.values(path.fillColor).map(n => Math.round(n * 255)), expected, `${kind}: row ${row}, column ${column}`);
    }
  }
});
function authored(derived = "", direct = "") {
  const shading = (fill: string) => `<w:tcPr><w:shd w:fill="${fill}"/></w:tcPr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook w:val="01E0"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1, 2].map(row => `<w:tr>${[0, 1].map(column => `<w:tc>${row === 0 && column === 0 ? direct : ""}<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Base">${shading("EEEEEE")}<w:tblStylePr w:type="nwCell">${shading("FFCC66")}</w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${["firstRow", "lastRow", "firstCol", "lastCol", "band1Horz", "band2Horz", "band1Vert", "band2Vert"].map(region => `<w:tblStylePr w:type="${region}">${shading("112233")}</w:tblStylePr>`).join("")}${derived}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const [derived, direct, expected] of [
  ["", "", [255, 204, 102]],
  ['<w:tblStylePr w:type="nwCell"><w:tcPr><w:shd w:fill="445566"/></w:tcPr></w:tblStylePr>', "", [68, 85, 102]],
  ['<w:tblStylePr w:type="nwCell"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr>', "", undefined],
  ["", '<w:tcPr><w:shd w:val="nil" w:fill="auto"/></w:tcPr>', undefined],
  ["", '<w:tcPr><w:shd w:fill="FFFFFF"/></w:tcPr>', [255, 255, 255]]
] as const)
it(`resolves inherited corners above edges and bands, below direct shading (${route}, ${derived}, ${direct})`, async () => {
  const pdf = await convert(authored(derived, direct), route);
  const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
  const colors = paths.map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255)));
  assert.deepEqual(colors, [...(expected ? [expected] : []), ...Array.from({length: 5}, () => [17, 34, 51])]);
});
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps corner fills bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("1 0.8 0.4 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("background storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...context, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "background paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
