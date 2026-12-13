import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-first-row-borders/reference.json" with {type: "json"};

for (const route of ["sync", "file", "async", "command"] as const) {
  // Run the complete matrix once per renderer; wrappers exercise each edge and override.
  for (const sample of reference.cases.filter(sample => route === "sync" || route === "file" || sample.name.endsWith("-override"))) {
    it(`inherits enabled first-row cell borders: ${sample.name} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-first-row-borders/${sample.name}.docx`, import.meta.url)));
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
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Cell 1Cell 2Cell 3Cell 4");
        const origins = display.glyphs.filter(glyph => glyph.unicode === "C").map(glyph => [glyph.matrix[4]!, 792 - glyph.baselineY]);
        for (const [index, origin] of origins.entries()) for (const [axis, value] of origin.entries())
          assert.ok(Math.abs(value - sample.origins[index]![axis]!) < 0.15, `cell ${index}, axis ${axis}: ${value} vs ${sample.origins[index]![axis]}`);
        const paths = display.paths.filter(path => path.strokeColor);
        assert.equal(paths.length, sample.paths.length, "only enabled first-row edges paint");
        for (const [index, path] of paths.entries()) {
          const expected = sample.paths[index]!;
          assert.equal(path.strokeWidth, expected.width);
          assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(value => Math.round(value * 255)), expected.color);
          const points = path.segments.flatMap(segment => "x" in segment && "y" in segment ? [[segment.x, 792 - segment.y]] : []);
          const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
          for (const [axis, value] of bounds.entries()) assert.ok(Math.abs(value - expected.bounds[axis]!) < 0.15, `edge ${index}, bound ${axis}: ${value} vs ${expected.bounds[axis]}`);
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
it(`keeps inherited first-row borders bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-first-row-borders/top-firstRow.docx", import.meta.url)));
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

for (const route of ["sync", "async"] as const)
for (const [name, look, childEdges, directEdges, expected] of [
  ["mask", 'w:val="0620"', "", "", ["CC3300", "CC3300"]],
  ["explicit disable overrides mask", 'w:val="0620" w:firstRow="0"', "", "", []],
  ["explicit enable overrides mask", 'w:val="0600" w:firstRow="1"', "", "", ["CC3300", "CC3300"]],
  ["parent edges merge individually", 'w:firstRow="1"', '<w:top w:val="single" w:sz="16" w:color="006699"/>', "", ["006699", "CC3300"]],
  ["child nil blocks parent", 'w:firstRow="1"', '<w:top w:val="nil"/>', "", ["CC3300"]],
  ["direct nil blocks style", 'w:firstRow="1"', "", '<w:top w:val="nil"/>', ["CC3300"]]
] as const) it(`resolves first-row border ${name} (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const parentEdges = ["top", "bottom"].map(side => `<w:${side} w:val="single" w:sz="16" w:color="CC3300"/>`).join("");
  const row = (text: string, edges = "") => `<w:tr><w:trPr><w:trHeight w:val="900" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcBorders>${edges}</w:tcBorders></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Child"/><w:tblLook ${look}/></w:tblPr>${row("A", directEdges)}${row("B")}</w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="table" w:styleId="Parent"><w:tblStylePr w:type="firstRow"><w:tcPr><w:tcBorders>${parentEdges}</w:tcBorders></w:tcPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Child"><w:basedOn w:val="Parent"/><w:tblStylePr w:type="firstRow"><w:tcPr><w:tcBorders>${childEdges}</w:tcBorders></w:tcPr></w:tblStylePr></w:style></w:styles>`)
  });
  const files = new Map([["/input.docx", input]]), args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AB");
  assert.deepEqual(display.paths.filter(path => path.strokeColor).map(path => [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(value => Math.round(value * 255).toString(16).padStart(2, "0")).join("").toUpperCase()), expected);
});
