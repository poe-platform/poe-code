import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-regional-borders/reference.json" with {type: "json"};

// The retained renderer emits one vertical segment per row; WASM may join
// adjoining segments. Compare painted coverage, without changing the renderer.
function joinedPaths(paths: {bounds: number[]; width: number; color: number[]}[]) {
  const sorted = paths.map(path => ({...path, bounds: [...path.bounds]})).sort((a, b) =>
    a.bounds[0]! - b.bounds[0]! || a.bounds[2]! - b.bounds[2]! || a.bounds[1]! - b.bounds[1]!);
  const joined: typeof sorted = [];
  for (const path of sorted) {
    const previous = joined.at(-1);
    if (previous && path.width === previous.width && path.color.join() === previous.color.join()
      && path.bounds[0] === path.bounds[2] && previous.bounds[0] === previous.bounds[2]
      && Math.abs(path.bounds[0]! - previous.bounds[0]!) < 0.15 && Math.abs(path.bounds[1]! - previous.bounds[3]!) < 0.15)
      previous.bounds[3] = path.bounds[3]!;
    else joined.push(path);
  }
  return joined;
}

for (const route of ["sync", "file", "async", "command"] as const) {
  // Run the recorded matrix once per renderer; wrappers cover a row and a corner.
  for (const sample of reference.cases.filter(sample => route === "sync" || route === "file" || sample.name === "bottom-lastRow" || sample.name === "left-seCell")) {
    it(`inherits enabled regional cell borders: ${sample.name} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-regional-borders/${sample.name}.docx`, import.meta.url)));
      const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
      const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
      try {
        await writeFuseFile(fs, "/input.docx", input);
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
          : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.getPageCount(), 1);
        const display = pdf.getPage(0).evaluateDisplayList();
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "A1B1A2B2A3B3A4B4");
        const origins = display.glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "B").map(glyph => [glyph.matrix[4]!, 792 - glyph.baselineY]);
        for (const [index, origin] of origins.entries()) for (const [axis, value] of origin.entries())
          assert.ok(Math.abs(value - sample.origins[index]![axis]!) < 0.15, `cell ${index}, axis ${axis}: ${value} vs ${sample.origins[index]![axis]}`);
        const strokes = display.paths.filter(path => path.strokeColor);
        assert.equal(new Set(strokes.map(path => JSON.stringify(path.segments))).size, strokes.length, "no duplicate strokes");
        const paths = joinedPaths(strokes.map(path => {
          const points = path.segments.flatMap(segment => "x" in segment && "y" in segment ? [[segment.x, 792 - segment.y]] : []);
          return {width: path.strokeWidth!, color: [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(value => Math.round(value * 255)),
            bounds: [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))]};
        }));
        const expected = joinedPaths(sample.paths);
        assert.equal(paths.length, expected.length, "only enabled regional edges paint");
        for (const [index, path] of paths.entries()) {
          assert.equal(path.width, expected[index]!.width);
          assert.deepEqual(path.color, expected[index]!.color);
          for (const [axis, value] of path.bounds.entries()) assert.ok(Math.abs(value - expected[index]!.bounds[axis]!) < 0.15, `edge ${index}, bound ${axis}: ${value} vs ${expected[index]!.bounds[axis]}`);
        }
        assert.deepEqual(input, original);
        assert.deepEqual(files.get("/input.docx"), original);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "file" || route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
      } finally { await fs.destroy(); }
    });
  }
}

for (const route of ["file", "command"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps inherited regional borders bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-regional-borders/bottom-lastRow.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 0.2 0 RG")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("border storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "border paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});

// Compare regional formatting to the established direct-cell renderer. The cell
// selections are explicit, independent of the production region selector.
const regions = [
  ["firstRow", "0620", [0, 1, 2, 3]], ["lastRow", "0640", [12, 13, 14, 15]],
  ["firstCol", "0680", [0, 4, 8, 12]], ["lastCol", "0700", [3, 7, 11, 15]],
  ["band1Horz", "0400", [0, 1, 2, 3, 8, 9, 10, 11]], ["band2Horz", "0400", [4, 5, 6, 7, 12, 13, 14, 15]],
  ["band1Vert", "0200", [0, 2, 4, 6, 8, 10, 12, 14]], ["band2Vert", "0200", [1, 3, 5, 7, 9, 11, 13, 15]],
  ["nwCell", "06a0", [0]], ["neCell", "0720", [3]], ["swCell", "06c0", [12]], ["seCell", "0740", [15]]
] as const;
const edgeXml = (side: string, color: string) => `<w:${side} w:val="${color === "nil" || color === "none" ? color : "single"}" w:sz="16" w:color="${color === "nil" || color === "none" ? "000000" : color}"/>`;
const edgesXml = (edges: Record<string, string>) => Object.entries(edges).map(([side, color]) => edgeXml(side, color)).join("");
const allEdges = {top: "CC3300", right: "CC3300", bottom: "CC3300", left: "CC3300"};
const conditional = (region: string, edges: Record<string, string>) => `<w:tblStylePr w:type="${region}"><w:tcPr><w:tcBorders>${edgesXml(edges)}</w:tcBorders></w:tcPr></w:tblStylePr>`;

for (const route of ["sync", "file"] as const)
it(`resolves all four regional edges, disabled flags, inheritance and overlaps (${route})`, async () => {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const tables: {look: string; style: string; parent?: string; expected: Record<string, string>[]; direct?: Record<string, string>; exception?: Record<string, string>}[] = [];
  for (const [region, look, cells] of regions) {
    tables.push({look: `w:val="${look}"`, style: conditional(region, allEdges),
      expected: Array.from({length: 16}, (_, i) => (cells as readonly number[]).includes(i) ? allEdges : {})});
    tables.push({look: 'w:val="01e0" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"',
      style: conditional(region, allEdges), expected: Array.from({length: 16}, () => ({}))});
  }
  // A corner wins per edge; nil/none block lower regions and parent styles.
  // The first row wins over columns, columns over vertical bands, vertical
  // bands over horizontal bands. Row exceptions precede direct cell overrides.
  tables.push({look: 'w:val="01e0"',
    parent: conditional("firstCol", {left: "CC3300", bottom: "CC3300"}),
    style: conditional("band1Horz", {top: "CC3300"}) + conditional("band1Vert", {top: "006699"})
      + conditional("firstCol", {top: "008000", left: "nil"}) + conditional("lastCol", {top: "008000"})
      + conditional("firstRow", {top: "660099"}) + conditional("lastRow", {top: "660099"})
      + conditional("nwCell", {top: "none", right: "006699"}) + conditional("seCell", allEdges),
    expected: [
      {top: "none", right: "006699", bottom: "CC3300", left: "nil"}, {top: "660099"}, {top: "660099"}, {top: "660099"},
      {top: "008000", bottom: "CC3300", left: "nil"}, {top: "006699"}, {top: "CC3300"}, {top: "008000"},
      {top: "008000", bottom: "CC3300", left: "nil"}, {top: "006699"}, {}, {top: "008000"},
      {top: "660099", bottom: "CC3300", left: "nil"}, {top: "660099"}, {top: "660099"}, allEdges
    ], direct: {top: "112233", bottom: "nil"}});
  tables.push({look: 'w:val="0740"', style: conditional("lastRow", allEdges) + conditional("seCell", {left: "006699"}),
    expected: Array.from({length: 16}, (_, i) => i < 12 ? {} : i === 15 ? {...allEdges, left: "006699"} : allEdges),
    exception: {top: "008000", right: "none"}, direct: {top: "112233", left: "nil"}});
  const makeDocument = (direct: boolean) => {
    const body = tables.map((table, index) => `<w:tbl><w:tblPr><w:tblStyle w:val="S${index}"/><w:jc w:val="center"/><w:tblLook ${table.look}/></w:tblPr><w:tblGrid>${Array.from({length: 4}, () => '<w:gridCol w:w="1800"/>').join("")}</w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr>${row === 3 && table.exception ? `<w:tblPrEx><w:tblBorders>${edgesXml(table.exception)}</w:tblBorders></w:tblPrEx>` : ""}<w:trPr><w:trHeight w:val="500" w:hRule="exact"/></w:trPr>${Array.from({length: 4}, (_, column) => {
      const cell = row * 4 + column;
      const edges = {...(direct ? {...table.expected[cell], ...(row === 3 ? table.exception : {})} : {}), ...(cell === 15 ? table.direct : {})};
      return `<w:tc><w:tcPr><w:tcBorders>${edgesXml(edges)}</w:tcBorders></w:tcPr><w:p><w:r><w:t>${cell}</w:t></w:r></w:p></w:tc>`;
    }).join("")}</w:tr>`).join("")}</w:tbl>`).join("");
    const styles = tables.map((table, index) => `${table.parent && !direct ? `<w:style w:type="table" w:styleId="P${index}">${table.parent}</w:style>` : ""}<w:style w:type="table" w:styleId="S${index}">${table.parent && !direct ? `<w:basedOn w:val="P${index}"/>` : ""}${direct ? "" : table.style}</w:style>`).join("");
    return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document ${namespace}><w:body>${body}</w:body></w:document>`), "word/styles.xml": new TextEncoder().encode(`<w:styles ${namespace}>${styles}</w:styles>`)});
  };
  const outputs = [];
  for (const direct of [false, true]) {
    const input = makeDocument(direct), original = input.slice(), files = new Map([["/input.docx", input]]);
    const fs = createMemoryFuseFileSystem(), args = ["--convert-to", "pdf", "/input.docx"];
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      outputs.push(Array.from({length: pdf.getPageCount()}, (_, i) => {
        const display = pdf.getPage(i).evaluateDisplayList();
        return {paths: display.paths, glyphs: display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.baselineY])};
      }));
      assert.deepEqual(input, original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
